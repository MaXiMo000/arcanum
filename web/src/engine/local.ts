// The static site's engine. This tab runs it, in a Web Worker (engine/worker.ts), on a database kept in the
// browser's origin private file system: each tab's database survives a reload, and nothing leaves the device.
// route() answers the API server's requests (api.ts) with the server's replies, and subscribe() stands in for
// its event socket. Pulling the plug is real: the worker is ended in the middle of a write, and a new one
// recovers the database from its log.
import { ApiError, type ApiErrorBody, type CrashSummary, type EngineEvent, type Limits, type QueryResult } from "../api";
import { DIRECTORY, type FromEngine, type ToEngine } from "./protocol";

// The server's defaults (Settings in server/app.py), so both versions behave alike.
const QUERY_TIMEOUT = 10; // seconds before a statement's worker is ended
const LAB_TIMEOUT = 120;
const LIMITS: Limits = { query_timeout: QUERY_TIMEOUT, max_rows: 1000, max_pages: 2500, max_sql_bytes: 20_000,
  max_import_bytes: 512 * 1024 };
const OPTIONS = JSON.stringify({
  max_keys: 4, max_pages: LIMITS.max_pages, pool_size: 64, event_limit: 20_000, memory_rows: 200_000,
  sort_memory_rows: 10_000, spill_bytes: 64 * 1024 * 1024, recursive_rows: 100_000, lock_timeout: 60,
  // Statements cancel themselves a little before their worker would be ended, as on the server.
  statement_timeout: Math.max(QUERY_TIMEOUT * 0.75, QUERY_TIMEOUT - 1.5),
});
// The crash demo as server/sessions.py runs it: batches of rows commit, and the plug is pulled a few commits in,
// here a random number of engine events into the next transaction (see _power_cut in arcanum/browser.py).
const CRASH_ROWS_PER_BATCH = 25;
const CRASH_COMMITS_BEFORE_KILL = [2, 6] as const;
const CRASH_EVENTS_INTO_NEXT = 200;
const CRASH_MAX_BATCHES = 1000;
const STALE_DAYS = 14; // databases of tabs closed this long ago are removed

type Reply = { ok: boolean; error?: ApiErrorBody; [field: string]: unknown };
type Progress = { committed_batches: number; rows: number };
type Listener = (message: { type: "events"; events: EngineEvent[] }) => void;

const TIMEOUT = Symbol("timeout");
const listeners = new Set<Listener>();
let generations = 0;

function deliver(events: EngineEvent[]) {
  for (const listener of listeners) listener({ type: "events", events });
}

/** One worker running the engine on one database. It starts loading Python as soon as it is made, and opens a
 * database once told which. */
class Engine {
  private readonly worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private readonly waiting = new Map<number, { resolve(reply: Reply): void; reject(reason: unknown): void }>();
  private requests = 0;
  readonly generation = ++generations;
  recoveredFrames = 0; // committed log frames replayed when the database opened
  progress: ((message: Progress) => void) | null = null;
  private readonly ready: Promise<this>;

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }: MessageEvent<FromEngine>) => {
        if (data.type === "ready") {
          this.recoveredFrames = data.recovered_frames;
          resolve(this);
        } else if (data.type === "failed") {
          console.error(data.message);
          reject(new ApiError(500, { type: "StartupError", message: "the database could not be opened" }));
        } else if (data.type === "reply") {
          this.waiting.get(data.id)?.resolve(JSON.parse(data.reply));
          this.waiting.delete(data.id);
        } else if (data.type === "events") {
          deliver((JSON.parse(data.batch) as EngineEvent[]).map((e) => ({ ...e, generation: this.generation })));
        } else if (data.type === "progress") {
          this.progress?.(JSON.parse(data.progress));
        } else {
          this.end();
        }
      };
    });
  }

  open(name: string): Promise<this> {
    this.post({ type: "start", name, options: OPTIONS });
    return this.ready;
  }

  private post(message: ToEngine) {
    this.worker.postMessage(message);
  }

  /** The engine's reply; rejects with TIMEOUT once `seconds` pass. */
  request(message: object, seconds: number): Promise<Reply> {
    const id = ++this.requests;
    return new Promise((resolve, reject) => {
      const timer = Number.isFinite(seconds) ? window.setTimeout(() => {
        this.waiting.delete(id);
        reject(TIMEOUT);
      }, seconds * 1000) : undefined;
      this.waiting.set(id, { resolve: (reply) => (window.clearTimeout(timer), resolve(reply)), reject });
      this.post({ type: "request", id, request: JSON.stringify(message) });
    });
  }

  /** Pull the plug: end the worker wherever it is, even in the middle of a write. */
  end() {
    this.worker.terminate();
    for (const { reject } of this.waiting.values()) {
      reject(new ApiError(500, { type: "WorkerLost", message: "the database worker stopped" }));
    }
    this.waiting.clear();
  }
}

let running: Engine | null = null; // the worker with a database open
let session: { id: string; engine: Promise<Engine> } | null = null; // what requests for a session wait for
// A worker loading Python ahead of need: this one while the page starts, another while the crash demo runs.
let spare: Engine | null = new Engine();

/** A worker on database `id` (created if missing), replacing the one running. */
function start(id: string): Promise<Engine> {
  running?.end();
  running = spare ?? new Engine();
  spare = null;
  return running.open(id);
}

function open(id: string, engine: Promise<Engine>): Promise<Engine> {
  session = { id, engine };
  engine.catch(() => {
    if (session?.engine === engine) session = null;
  });
  return engine;
}

async function folder() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });
}

const gone = () => new ApiError(404, { type: "UnknownSession", message: "this database is gone; reload the page for a fresh one" });

/** The engine on session `id`: the running one, or a new worker on that database (after a reload). */
function engineFor(id: string): Promise<Engine> {
  if (session?.id === id) return session.engine;
  return open(id, (async () => {
    await (await folder()).getFileHandle(id).catch(() => {
      throw gone();
    });
    return start(id);
  })());
}

/** The engine's reply to `message`. A request that outruns `seconds` gets its worker ended, as on the server;
 * a new one recovers the database, so committed data survives. */
async function ask(id: string, message: object, seconds = QUERY_TIMEOUT): Promise<Reply> {
  const engine = await engineFor(id);
  try {
    return await engine.request(message, seconds);
  } catch (e) {
    if (e !== TIMEOUT) throw e;
    deliver([{ kind: "worker_restart", reason: "timeout", generation: engine.generation }]);
    void open(id, start(id));
    throw new ApiError(408, { type: "QueryTimeout", message: `the statement ran longer than ${seconds} seconds and was `
      + "stopped; committed data is unaffected" });
  }
}

function ok({ ok: succeeded, error, ...rest }: Reply) {
  if (!succeeded) throw new ApiError(400, error!);
  return rest;
}

function queryReply(reply: Reply) {
  const { results, stats, waiting } = ok(reply);
  return waiting ? { results, stats, waiting } : { results, stats };
}

function capped(text: string, most: number, type: string, message: string) {
  if (new TextEncoder().encode(text).length > most) throw new ApiError(413, { type, message });
}

async function createSession() {
  const id = crypto.randomUUID();
  const engine = await open(id, start(id));
  const state = ok(await ask(id, { op: "state", node_limit: 1 }));
  void removeStale(id);
  return { id, recovered_frames: engine.recoveredFrames, tables: state.tables, limits: LIMITS };
}

/** Remove a database's files, once its worker has let go of them. */
async function remove(id: string) {
  const files = await folder();
  for (const name of [id, `${id}-wal`]) {
    for (let attempt = 0; ; attempt++) {
      try {
        await files.removeEntry(name);
        break;
      } catch (e) {
        if (!(e instanceof DOMException) || e.name === "NotFoundError") break;
        if (attempt >= 20) throw e;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
}

async function deleteSession(id: string) {
  if (session?.id === id) {
    running?.end();
    running = session = null;
  }
  await remove(id);
}

/** Databases of tabs closed long ago. A tab still open holds its files, so they cannot be removed. */
async function removeStale(keep: string) {
  const files = (await folder()) as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
  const cutoff = Date.now() - STALE_DAYS * 24 * 3600 * 1000;
  for await (const entry of files.values()) {
    if (entry.kind !== "file" || entry.name.startsWith(keep)) continue;
    const file = await (entry as FileSystemFileHandle).getFile();
    if (file.lastModified < cutoff) await files.removeEntry(entry.name).catch(() => undefined);
  }
}

/** Pull the plug, as server/sessions.py does: the engine stops dead a few commits into a stream of write
 * transactions, partway into the next one; a new worker opens the database, and every acknowledged commit must
 * be back. */
async function crash(id: string, duringWrite: boolean): Promise<CrashSummary> {
  const engine = await engineFor(id);
  spare ??= new Engine(); // the one that will recover the database loads while the workload runs
  const seen: { last: Progress | null } = { last: null };
  const random = (n: number) => Math.floor(Math.random() * n);
  const recovered = open(id, (async () => {
    if (duringWrite) {
      const [least, most] = CRASH_COMMITS_BEFORE_KILL;
      const kill = { commits: least + random(most - least + 1), events: 1 + random(CRASH_EVENTS_INTO_NEXT) };
      engine.progress = (progress) => {
        seen.last = progress;
      };
      // The power cut ends the request; it only returns if the workload stops by itself (the database is full).
      await engine.request({ op: "workload", batches: CRASH_MAX_BATCHES, rows_per_batch: CRASH_ROWS_PER_BATCH, kill },
        Infinity).catch(() => undefined);
    }
    deliver([{ kind: "crash", during_write: duringWrite, generation: engine.generation }]);
    return start(id); // ends the old worker; opening the database in the new one replays the log
  })());
  const after = await recovered;
  const summary: CrashSummary = { recovered_frames: after.recoveredFrames, during_write: duringWrite };
  const acknowledged = seen.last?.rows;
  if (acknowledged !== undefined) {
    const reply = ok(await after.request({ op: "query", sql: "SELECT count(*) FROM crash_demo", max_rows: 1 },
      QUERY_TIMEOUT));
    const rows = (reply.results as QueryResult[])[0]!.rows[0]![0] as number;
    // Every acknowledged commit must be back. The transaction the plug interrupted is there whole (it reached its
    // commit frame) or not at all.
    Object.assign(summary, { acknowledged_rows: acknowledged, rows_after_recovery: rows, in_flight_rows: CRASH_ROWS_PER_BATCH,
      in_flight_committed: rows > acknowledged,
      consistent: rows === acknowledged || rows === acknowledged + CRASH_ROWS_PER_BATCH });
  }
  deliver([{ kind: "recovered", ...summary, generation: after.generation }]);
  return summary;
}

type Body = Record<string, unknown> & { sql?: string; csv?: string; during_write?: boolean };
const ROUTES: [string, RegExp, (params: string[], body: Body) => Promise<unknown>][] = [
  ["POST", /^\/sessions$/, () => createSession()],
  ["DELETE", /^\/sessions\/([^/]+)$/, ([id]) => deleteSession(id!)],
  ["GET", /^\/sessions\/([^/]+)\/state$/, async ([id]) => ({ ...ok(await ask(id!, { op: "state" })), limits: LIMITS })],
  ["POST", /^\/sessions\/([^/]+)\/query$/, async ([id], body) => {
    capped(body.sql ?? "", LIMITS.max_sql_bytes, "SqlTooLong", `SQL is limited to ${LIMITS.max_sql_bytes} bytes`);
    return queryReply(await ask(id!, { op: "query", sql: body.sql, session: body.session, max_rows: LIMITS.max_rows }));
  }],
  ["POST", /^\/sessions\/([^/]+)\/import$/, async ([id], body) => {
    capped(body.csv ?? "", LIMITS.max_import_bytes, "CsvTooLarge",
      `CSV imports are limited to ${LIMITS.max_import_bytes / 1024} KB`);
    const reply = await ask(id!, { op: "import", ...body, max_rows: LIMITS.max_rows });
    return reply.ok && "preview" in reply ? reply.preview : queryReply(reply);
  }],
  ["GET", /^\/sessions\/([^/]+)\/tickets\/([^/]+)$/, async ([id, ticket]) =>
    queryReply(await ask(id!, { op: "ticket", ticket }))],
  ["POST", /^\/sessions\/([^/]+)\/tickets\/([^/]+)\/cancel$/, async ([id, ticket]) =>
    queryReply(await ask(id!, { op: "cancel", ticket }))],
  ["POST", /^\/sessions\/([^/]+)\/crash$/, ([id], body) => crash(id!, body?.during_write ?? true)],
  ["POST", /^\/sessions\/([^/]+)\/cluster$/, async ([id], body) => ok(await ask(id!, { op: "cluster", ...body }))],
  ["POST", /^\/sessions\/([^/]+)\/labs\/([^/]+)$/, async ([id, lab], body) =>
    ok(await ask(id!, { op: "lab", lab, params: body }, LAB_TIMEOUT))],
];

/** The reply the API server would give to `method path` with `body`. */
export async function route(method: string, path: string, body: unknown): Promise<unknown> {
  for (const [verb, pattern, answer] of ROUTES) {
    const match = verb === method ? pattern.exec(path) : null;
    if (match) return answer(match.slice(1).map(decodeURIComponent), (body ?? {}) as Body);
  }
  throw new ApiError(404, { type: "NotAvailable", message: "this needs the API server, which the static site does not have" });
}

/** Receive the engine's event batches, as the server's event socket sends them. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
