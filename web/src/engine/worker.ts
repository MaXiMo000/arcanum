// The engine's Web Worker in the static site: Pyodide runs the Python engine (arcanum/browser.py) on a database
// in the browser's origin private file system (OPFS). engine/local.ts talks to it. Requests, replies, event
// batches and crash-workload progress travel as the engine's own JSON, the messages the server's worker process
// sends over its pipes.
import { loadPyodide } from "pyodide";
import { DIRECTORY, type FromEngine, type ToEngine } from "./protocol";

// The engine's Python sources, bundled as text. The API server's own modules are not needed in a browser.
const SOURCES = import.meta.glob<string>(
  ["../../../arcanum/**/*.py", "!../../../arcanum/server/{app,sessions,classroom,__main__}.py"],
  { query: "?raw", import: "default", eager: true },
);
const PACKAGE_ROOT = "/home/pyodide/"; // on Python's import path

interface PythonEngine {
  db: { recovered_frames: number };
}
interface SyncHandle {
  close(): void;
}
interface BrowserModule {
  start(name: string, handles: Map<string, SyncHandle>, sendEvents: (batch: string) => void,
    report: (progress: string) => void, options: string): PythonEngine;
  handle(engine: PythonEngine, request: string): string;
}

const scope = self as unknown as {
  postMessage(message: FromEngine): void;
  onmessage: ((event: MessageEvent<ToEngine>) => void) | null;
};

/** Synchronous access handles for the database and its log, the files the engine opens by name. */
async function openFiles(name: string): Promise<Map<string, SyncHandle>> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(DIRECTORY, { create: true });
  const handles = new Map<string, SyncHandle>();
  for (const file of [name, `${name}-wal`]) {
    const entry = (await folder.getFileHandle(file, { create: true })) as FileSystemFileHandle & {
      createSyncAccessHandle(): Promise<SyncHandle>;
    };
    // A worker that was just ended may hold the file for a moment longer, longer still on a busy machine.
    for (let attempt = 0; ; attempt++) {
      try {
        handles.set(file, await entry.createSyncAccessHandle());
        break;
      } catch (e) {
        if (attempt >= 100 || !(e instanceof DOMException && e.name === "NoModificationAllowedError")) throw e;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  return handles;
}

/** Python and the engine's modules, loaded as soon as the worker starts, before it is told which database to open. */
async function load(): Promise<BrowserModule> {
  const python = await loadPyodide({
    indexURL: import.meta.env.DEV ? "/node_modules/pyodide/" : `${import.meta.env.BASE_URL}pyodide/`,
    stdout: (line) => console.log(line),
    stderr: (line) => console.warn(line),
  });
  for (const [path, text] of Object.entries(SOURCES)) {
    const target = PACKAGE_ROOT + path.replace(/^(\.\.\/)+/, "");
    python.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
    python.FS.writeFile(target, text);
  }
  return python.pyimport("arcanum.browser") as unknown as BrowserModule;
}

const loading = load();
loading.catch(() => undefined); // reported when the worker is told to start

async function start(name: string, options: string): Promise<[BrowserModule, PythonEngine, Map<string, SyncHandle>]> {
  const module = await loading;
  const handles = await openFiles(name);
  const engine = module.start(
    name,
    handles,
    (batch) => scope.postMessage({ type: "events", batch }),
    (progress) => scope.postMessage({ type: "progress", progress }),
    options,
  );
  return [module, engine, handles];
}

let engine: Promise<[BrowserModule, PythonEngine, Map<string, SyncHandle>]> | null = null;

scope.onmessage = async ({ data }) => {
  if (data.type === "start") {
    engine = start(data.name, data.options);
    try {
      const [, opened] = await engine;
      scope.postMessage({ type: "ready", recovered_frames: opened.db.recovered_frames });
    } catch (e) {
      scope.postMessage({ type: "failed", message: String(e) });
    }
    return;
  }
  const [module, opened, handles] = await engine!;
  let reply: string;
  try {
    reply = module.handle(opened, data.request);
  } catch {
    // Python is gone: only the crash demo's os._exit gets here. Let go of the files at once, as the system does
    // for a killed process, so the worker that recovers them does not wait for this one to be torn down.
    for (const handle of handles.values()) handle.close();
    scope.postMessage({ type: "exited" });
    return;
  }
  scope.postMessage({ type: "reply", id: data.id, reply });
};
