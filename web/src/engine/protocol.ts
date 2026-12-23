// Messages between the page (engine/local.ts) and the engine's Web Worker (engine/worker.ts). Requests,
// replies, event batches and crash-workload progress are the engine's own JSON.

export const DIRECTORY = "arcanum"; // the folder in the origin private file system holding each tab's database

export type ToEngine =
  | { type: "start"; name: string; options: string }
  | { type: "request"; id: number; request: string };

export type FromEngine =
  | { type: "ready"; recovered_frames: number }
  | { type: "failed"; message: string }
  | { type: "reply"; id: number; reply: string }
  | { type: "events"; batch: string }
  | { type: "progress"; progress: string }
  | { type: "exited" }; // the engine stopped dead (the crash demo's power cut)
