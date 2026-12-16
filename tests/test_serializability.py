"""A randomized checker for SERIALIZABLE: every concurrent history must match some serial order.

Each history runs three short transactions over a handful of keys, their statements interleaved at random
across sessions. A transaction that fails (a write conflict, a serialization failure) rolls back. The ones
that commit must be explainable by running them one after another in some order: each must read exactly
what it read, and together they must leave exactly the final table. A plain model of the statements replays
every order of the committed transactions to look for one.
"""

import itertools
import random

from arcanum import ArcanumError, Database
from arcanum.storage.files import CountingMemFileSystem

KEYS = range(6)
HISTORIES = 1000


def program(rng):
    """One transaction's statements: reads, blind writes, and writes computed from what it read so far."""
    ops = []
    for _ in range(rng.randint(2, 4)):
        kind, key = rng.choice(["get", "get", "sum", "add", "copy", "put", "delete"]), rng.choice(KEYS)
        ops.append((kind, key, key + rng.randint(1, 3) if kind == "sum" else rng.randint(1, 99)))
    return ops


def derived(reads):
    """What a "copy" writes: a value that depends on everything its transaction read before it."""
    return sum(value or 0 for value in reads) % 1000


def statement(op, reads):
    kind, key, arg = op
    return {
        "get": f"SELECT v FROM kv WHERE k = {key}",
        "sum": f"SELECT coalesce(sum(v), 0) FROM kv WHERE k BETWEEN {key} AND {arg}",
        "add": f"UPDATE kv SET v = v + {arg} WHERE k = {key}",
        "copy": f"INSERT INTO kv VALUES ({key}, {derived(reads)}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
        "put": f"INSERT INTO kv VALUES ({key}, {arg}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
        "delete": f"DELETE FROM kv WHERE k = {key}",
    }[kind]


def replay(initial, programs, order):
    """Run whole transactions one after another on a dict: (what each one read, the final state)."""
    state, reads = dict(initial), {}
    for t in order:
        seen = reads[t] = []
        for kind, key, arg in programs[t]:
            if kind == "get":
                seen.append(state.get(key))
            elif kind == "sum":
                seen.append(sum(v for k, v in state.items() if key <= k <= arg))
            elif kind == "add" and key in state:
                state[key] += arg
            elif kind in ("copy", "put"):
                state[key] = derived(seen) if kind == "copy" else arg
            elif kind == "delete":
                state.pop(key, None)
    return reads, state


def run_history(rng, isolation):
    """Interleave three transactions at random; (initial, programs, committed, what each read, final)."""
    db = Database("db", fs=CountingMemFileSystem(), max_keys=4)
    initial = {k: rng.randint(0, 50) for k in KEYS if rng.random() < 0.7}
    db.execute("CREATE TABLE kv (k INTEGER PRIMARY KEY, v INTEGER)")
    for k, v in initial.items():
        db.execute(f"INSERT INTO kv VALUES ({k}, {v})")
    programs = [program(rng) for _ in range(3)]
    sessions = [db.connect() for _ in programs]
    reads = [[] for _ in programs]
    done = [0] * len(programs)  # statements run: BEGIN, the program, then COMMIT
    committed, running = [], set(range(len(programs)))
    while running:
        t = rng.choice(sorted(running))
        conn, ops = sessions[t], programs[t]
        try:
            if done[t] == 0:
                conn.execute(f"BEGIN ISOLATION LEVEL {isolation}")
            elif done[t] <= len(ops):
                op = ops[done[t] - 1]
                rows = conn.execute(statement(op, reads[t])).rows
                if op[0] in ("get", "sum"):
                    reads[t].append(rows[0][0] if rows else None)
            else:
                conn.execute("COMMIT")
                committed.append(t)
                running.discard(t)
            done[t] += 1
        except ArcanumError:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            running.discard(t)
    final = dict(db.execute("SELECT k, v FROM kv").rows)
    db.close()
    return initial, programs, committed, reads, final


def serial_order(initial, programs, committed, reads, final):
    """An order of the committed transactions that explains the history, or None."""
    for order in itertools.permutations(committed):
        seen, state = replay(initial, programs, order)
        if state == final and all(seen[t] == reads[t] for t in committed):
            return order
    return None


def test_serializable_histories_always_match_a_serial_order():
    aborted = 0
    for seed in range(HISTORIES):
        history = run_history(random.Random(seed), "SERIALIZABLE")
        initial, programs, committed, reads, final = history
        aborted += len(programs) - len(committed)
        assert serial_order(*history) is not None, (
            f"seed {seed}: no serial order explains it\n  initial {initial}\n  programs {programs}\n"
            f"  committed {committed}, read {reads}\n  final {final}")
    assert aborted > HISTORIES // 4  # the interleavings really conflict


def test_the_checker_catches_what_snapshot_isolation_allows():
    # REPEATABLE READ is snapshot isolation, which lets write skew commit; the same histories must then
    # include some that no serial order explains.
    anomalies = [seed for seed in range(200)
                 if serial_order(*run_history(random.Random(seed), "REPEATABLE READ")) is None]
    assert anomalies
