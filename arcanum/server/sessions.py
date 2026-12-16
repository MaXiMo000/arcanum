"""Sessions: one database file and one engine worker process per visitor.

Requests to a worker run one at a time (a per-session lock) in a thread, so
the event loop never blocks, and at most `max_concurrent_queries` run across
all sessions at once, no more than `max_queries_per_client` of them for any
one client. A request that outlives the statement timeout gets its
worker killed and restarted; the database recovers from its log like after
any crash, so committed data survives.
"""

import asyncio
import contextlib
import json
import multiprocessing
import os
import random
import re
import secrets
import threading
import time
import weakref
from pathlib import Path

from .worker import MAX_MESSAGE_BYTES, receive, send, worker_main

STARTUP_TIMEOUT = 60
# The crash demo commits batches of rows and pulls the plug after a random number of them,
# a few milliseconds into the next transaction.
CRASH_ROWS_PER_BATCH = 25
CRASH_COMMITS_BEFORE_KILL = (2, 6)
CRASH_DELAY_SECONDS = 0.01
CRASH_MAX_BATCHES = 1000
SESSION_ID = re.compile(r"^[A-Za-z0-9_-]{24}$")  # secrets.token_urlsafe(18)
SESSION_FILE = re.compile(r"^[A-Za-z0-9_-]{24}\.db(-wal)?$")


class SessionError(Exception):
    def __init__(self, status, error_type, message):
        super().__init__(message)
        self.status = status
        self.error = {"type": error_type, "message": message}


class Subscriber:
    """One WebSocket listener: a bounded queue of event batches."""

    def __init__(self, client):
        self.client = client
        self.queue = asyncio.Queue(maxsize=500)
        self.dropped = 0

    def offer(self, batch):
        try:
            self.queue.put_nowait(batch)
        except asyncio.QueueFull:
            self.dropped += len(batch)  # a slow client loses events rather than slowing the engine

    def close(self):
        """Tell the listener its session has ended (None in the queue ends its loop)."""
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)


class Session:
    def __init__(self, session_id, path, settings, loop, slots, owner, client_slots):
        self.id = session_id
        self.path = path
        self.settings = settings
        self.loop = loop
        self.slots = slots  # shared limit on statements running at once
        self.owner = owner  # client address that created the session
        self.client_slots = client_slots  # the owner's own limit, shared by all its sessions
        self.lock = asyncio.Lock()
        self.subscribers = set()
        self.last_used = time.monotonic()
        self.generation = 0
        self.recovered_frames = 0
        self.process = None

    # ---- worker lifecycle (called from threads) ------------------------------------------

    def start(self):
        context = multiprocessing.get_context("spawn")
        conn, child_conn = context.Pipe()
        event_reader, event_writer = context.Pipe(duplex=False)
        s = self.settings
        options = {"max_keys": s.max_keys, "max_pages": s.max_pages, "pool_size": s.pool_size,
                   "event_limit": s.event_limit, "memory_rows": s.memory_rows, "spill_bytes": s.spill_bytes,
                   "sort_memory_rows": s.sort_memory_rows, "recursive_rows": s.recursive_rows,
                   "memory_mb": s.worker_memory_mb, "lock_timeout": s.lock_timeout,
                   # Statements cancel themselves a little before the worker would be killed, so a slow
                   # query fails with a clean error and the worker (with its open transactions) survives.
                   "statement_timeout": max(s.query_timeout * 0.75, s.query_timeout - 1.5)}
        self.process = context.Process(target=worker_main, args=(str(self.path), child_conn, event_writer, options),
                                       daemon=True)
        self.process.start()
        child_conn.close()
        event_writer.close()  # the pump sees end-of-file once the worker exits
        self.conn = conn
        self.generation += 1
        threading.Thread(target=self._pump, args=(event_reader, self.generation), daemon=True).start()
        if not conn.poll(STARTUP_TIMEOUT):
            self.kill()
            raise SessionError(500, "StartupError", "the database worker did not start")
        ready = receive(conn)
        if not ready.get("ready"):
            self.kill()
            raise SessionError(500, "StartupError", "the database could not be opened")
        self.recovered_frames = ready["recovered_frames"]

    def kill(self):
        if self.process is not None:
            if self.process.is_alive():
                self.process.kill()
            self.process.join(10)

    def call(self, message, timeout):
        """Send one request and wait for its reply; restart the worker if it runs too long or dies."""
        try:
            send(self.conn, message)
            if self.conn.poll(timeout):
                return receive(self.conn)
        except (EOFError, OSError, ValueError) as e:
            self.restart("worker_lost")
            raise SessionError(500, "WorkerLost", "the database worker stopped unexpectedly and was restarted") from e
        self.restart("timeout")
        raise SessionError(408, "QueryTimeout",
                           f"the statement ran longer than {timeout:g} seconds and was stopped; "
                           "committed data is unaffected")

    def restart(self, reason):
        self.kill()
        self.broadcast([{"kind": "worker_restart", "reason": reason}])
        self.start()

    def _pump(self, reader, generation):
        while True:
            try:
                batch = json.loads(reader.recv_bytes(MAX_MESSAGE_BYTES))
            except (EOFError, OSError, ValueError):
                reader.close()
                return
            if not isinstance(batch, list):
                continue
            for event in batch:
                event["generation"] = generation
            self.loop.call_soon_threadsafe(self._deliver, batch)

    def broadcast(self, batch):
        """Send server-side events (crash, restart) to listeners; safe from any thread."""
        self.loop.call_soon_threadsafe(self._deliver, [dict(e, generation=self.generation) for e in batch])

    def _deliver(self, batch):
        for subscriber in list(self.subscribers):
            subscriber.offer(batch)

    # ---- requests (called from the event loop) ----------------------------------------------

    @contextlib.asynccontextmanager
    async def _slot(self, slots=None, busy="the server is busy; try again shortly"):
        """Hold one of `slots` (the shared statement slots unless given) while the body runs.

        A statement first takes one of its client's own slots, shared by all the client's sessions, so one
        client never holds every statement slot: a statement that cannot stop early (a single regular-expression
        match runs until its worker is killed) keeps only its own client waiting."""
        slots = slots or self.slots
        waits = [(slots, (503, "ServerBusy", busy))]
        if slots is self.slots:
            waits.insert(0, (self.client_slots, (429, "ClientBusy", "another of your statements is still running; "
                                                 "try again when it finishes")))
        deadline = asyncio.get_running_loop().time() + self.settings.queue_timeout
        async with contextlib.AsyncExitStack() as held:
            for semaphore, refusal in waits:
                try:
                    async with asyncio.timeout_at(deadline):
                        await held.enter_async_context(semaphore)
                except TimeoutError:
                    raise SessionError(*refusal) from None
            self.last_used = time.monotonic()
            try:
                yield
            finally:
                self.last_used = time.monotonic()

    async def request(self, message, timeout=None, slots=None, busy="the server is busy; try again shortly"):
        """Send a message to the worker and wait for its reply, holding one of `slots` (the shared statement
        slots unless given; labs pass their own, so a long lab never keeps a statement waiting)."""
        async with self.lock, self._slot(slots, busy):
            return await asyncio.to_thread(self.call, message, timeout or self.settings.query_timeout)

    async def crash(self, during_write):
        async with self.lock, self._slot():
            return await asyncio.to_thread(self._crash, during_write)

    def _crash(self, during_write):
        rows_per_batch, committed = CRASH_ROWS_PER_BATCH, None
        if during_write:
            # Let a few transactions commit, then kill the worker while it is inside the next one.
            target = random.randint(*CRASH_COMMITS_BEFORE_KILL)
            send(self.conn, {"op": "workload", "batches": CRASH_MAX_BATCHES, "rows_per_batch": rows_per_batch})
            while committed is None or committed["committed_batches"] < target:
                if not self.conn.poll(self.settings.query_timeout):
                    break
                message = receive(self.conn)
                if not message.get("progress"):
                    break  # the workload stopped (for example, the database is full)
                committed = message
            time.sleep(random.uniform(0, CRASH_DELAY_SECONDS))
        self.broadcast([{"kind": "crash", "during_write": during_write}])
        self.kill()
        if during_write:
            # Commits acknowledged before the kill may still be waiting in the pipe; count them too.
            try:
                while self.conn.poll(0):
                    message = receive(self.conn)
                    if message.get("progress"):
                        committed = message
            except (EOFError, OSError, ValueError):
                pass
        self.start()  # opening the database replays the log
        summary = {"recovered_frames": self.recovered_frames, "during_write": during_write}
        if during_write and committed is not None:
            reply = self.call({"op": "query", "sql": "SELECT count(*) FROM crash_demo", "max_rows": 1},
                              self.settings.query_timeout)
            rows = reply["results"][0]["rows"][0][0]
            # Every acknowledged commit must be back. The transaction that was running when the
            # plug was pulled is all there (it reached its commit frame) or not there at all.
            summary.update(acknowledged_rows=committed["rows"], rows_after_recovery=rows,
                           in_flight_rows=rows_per_batch, in_flight_committed=rows > committed["rows"],
                           consistent=rows in (committed["rows"], committed["rows"] + rows_per_batch))
        self.broadcast([{"kind": "recovered", **summary}])
        return summary

    async def close(self):
        async with self.lock:
            await asyncio.to_thread(self._close)

    def _close(self):
        if self.process is not None and self.process.is_alive():
            try:
                send(self.conn, {"op": "close"})  # a clean close checkpoints and removes the log
                if self.conn.poll(10):
                    receive(self.conn)
            except (EOFError, OSError, ValueError):
                pass
        self.kill()


class SessionManager:
    def __init__(self, settings):
        self.settings = settings
        self.sessions = {}
        self.slots = None  # created inside the running event loop
        self.lab_slots = None  # labs run long: they share their own, smaller limit
        # Each client's statement slots, kept while any of its sessions (even one still closing) holds them.
        self.client_slots = weakref.WeakValueDictionary()
        data_dir = Path(settings.data_dir)
        data_dir.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            os.chmod(data_dir, 0o700)  # session databases are readable by this user only
        for entry in data_dir.iterdir():  # files left by a previous run belong to sessions that no longer exist
            if entry.is_file() and SESSION_FILE.match(entry.name):
                entry.unlink()

    async def create(self, owner):
        if self.slots is None:
            self.slots = asyncio.Semaphore(self.settings.max_concurrent_queries)
            self.lab_slots = asyncio.Semaphore(self.settings.max_concurrent_labs)
        owned = [s for s in self.sessions.values() if s.owner == owner]
        if len(owned) >= self.settings.max_sessions_per_client:
            # A forgotten tab, or someone else on the same network: give way when its database has sat idle.
            oldest = min(owned, key=lambda s: s.last_used)
            if time.monotonic() - oldest.last_used <= self.settings.session_ttl / 10 or oldest.lock.locked():
                raise SessionError(429, "TooManySessions",
                                   f"Arcanum is already open in {len(owned)} tabs on your network; close one, or "
                                   "try again in a minute or two")
            await self.delete(oldest.id)
        if len(self.sessions) >= self.settings.max_sessions:
            await self.reap(force_oldest=True)
        if len(self.sessions) >= self.settings.max_sessions:
            raise SessionError(503, "ServerFull", "too many active sessions; try again in a few minutes")
        session_id = secrets.token_urlsafe(18)
        client_slots = self.client_slots.setdefault(owner, asyncio.Semaphore(self.settings.max_queries_per_client))
        session = Session(session_id, Path(self.settings.data_dir) / f"{session_id}.db", self.settings,
                          asyncio.get_running_loop(), self.slots, owner, client_slots)
        self.sessions[session_id] = session  # reserve the slot while the worker starts
        try:
            await asyncio.to_thread(session.start)
        except BaseException:
            del self.sessions[session_id]
            raise
        return session

    def get(self, session_id):
        session = self.sessions.get(session_id) if SESSION_ID.match(session_id) else None
        if session is None:
            raise SessionError(404, "UnknownSession", "this session has ended (the server restarted, or it sat idle "
                               "too long); reload the page for a fresh database")
        return session

    async def delete(self, session_id):
        session = self.get(session_id)
        del self.sessions[session_id]
        for subscriber in list(session.subscribers):
            subscriber.close()
        await session.close()
        for suffix in ("", "-wal"):
            with contextlib.suppress(FileNotFoundError):
                os.remove(f"{session.path}{suffix}")

    async def reap(self, force_oldest=False):
        """Close sessions idle longer than the TTL; optionally also the least recently used one."""
        now = time.monotonic()
        idle = [s for s in self.sessions.values() if now - s.last_used > self.settings.session_ttl]
        if force_oldest and not idle and self.sessions:
            oldest = min(self.sessions.values(), key=lambda s: s.last_used)
            if now - oldest.last_used > self.settings.session_ttl / 10:
                idle = [oldest]
        for session in idle:
            if not session.lock.locked():
                await self.delete(session.id)

    async def close_all(self):
        for session_id in list(self.sessions):
            await self.delete(session_id)
