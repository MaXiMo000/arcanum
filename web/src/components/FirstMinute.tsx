// The first minute: three things to try, each on the real engine, so a visitor watches a B+tree split, pulls the
// plug and counts every committed row back before reading anything. Shown until hidden; "About" brings it back.
import { useState } from "react";
import { STATIC, type CrashSummary } from "../api";
import { plural, type Outcome } from "../learn/outcome";

// Five keys past the largest land in the last leaf, which holds four at most (small nodes, so splits show).
const GROW = `INSERT INTO customers (id, name, city)
SELECT n, 'Visitor ' || n, 'Lima'
FROM generate_series((SELECT max(id) FROM customers) + 1, (SELECT max(id) FROM customers) + 5) AS g(n)`;
const COUNT = "SELECT count(*) FROM crash_demo";

interface Props {
  ready: boolean; // the database is open
  replaying: boolean; // the stage is still playing a crash the engine has already recovered from
  run: (sql: string) => Promise<Outcome | null>;
  crash: () => Promise<CrashSummary | null>;
  onHide: () => void;
  onCourse: () => void;
  onPlay: () => void;
}

function grew({ stats }: Outcome) {
  const root = stats.root_grew ? " and the root grew a level" : "";
  return `${plural(stats.splits, "split")}${root}: the last leaf was full, so it split in two and its parent took the `
    + `new dividing key. ${plural(stats.log_frames, "log frame")} made it durable.`;
}

function recovered(summary: CrashSummary) {
  const lost = (summary.acknowledged_rows ?? 0) - (summary.rows_after_recovery ?? 0);
  if (lost > 0) return `${plural(lost, "acknowledged row")} missing after recovery.`;
  const tail = summary.in_flight_committed
    ? "The transaction cut off had just committed, so it is there whole."
    : "The transaction cut off mid-write left nothing behind.";
  return `Every acknowledged row came back, ${plural(summary.acknowledged_rows ?? 0, "row")}, `
    + `after ${plural(summary.recovered_frames, "log frame")} were replayed. ${tail}`;
}

export function FirstMinute({ ready, replaying, run, crash, onHide, onCourse, onPlay }: Props) {
  const [grown, setGrown] = useState<Outcome | null>(null);
  const [crashed, setCrashed] = useState<CrashSummary | null>(null);
  const [counted, setCounted] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };
  const count = counted?.results[0]?.rows[0]?.[0];
  const idle = ready && !busy && !replaying;
  const recovery = replaying ? null : crashed; // told once the stage has shown it, not before

  return (
    <section className="first-minute surface" aria-labelledby="first-minute-title">
      <button className="icon-button first-minute-hide" onClick={onHide} aria-label="Hide this guide">
        ✕
      </button>
      <p className="eyebrow">A SQL database, written from scratch</p>
      <h2 id="first-minute-title">{STATIC ? "It is running in this tab." : "Watch it work."}</h2>
      <p className="muted">
        {STATIC ? "Pure Python, compiled to WebAssembly: " : "Pure Python: "}
        its own B+trees, buffer pool, write-ahead log and crash recovery. Everything on screen comes from the engine.
      </p>
      <ol className="first-steps">
        <li>
          <button className="button primary" disabled={!idle} onClick={() => act(async () => setGrown(await run(GROW)))}>
            Insert 5 rows
          </button>
          <p aria-live="polite">{grown ? grew(grown) : "and watch the last leaf of the customers tree split."}</p>
        </li>
        <li>
          <button className="button danger-outline" disabled={!idle}
            onClick={() => act(async () => setCrashed(await crash()))}>
            <span aria-hidden="true">⏻</span> Pull the plug
          </button>
          <p aria-live="polite">
            {recovery
              ? recovered(recovery)
              : "in the middle of a write. The engine stops dead and loses its memory; it recovers from its log."}
          </p>
        </li>
        <li>
          <button className="button ghost" disabled={!idle || !recovery}
            onClick={() => act(async () => setCounted(await run(COUNT)))}>
            Count them yourself
          </button>
          <p aria-live="polite">{count !== undefined ? `count(*) says ${count}: nothing acknowledged was lost.` : "after the crash, with SQL."}</p>
        </li>
      </ol>
      <p className="first-minute-more">
        <button className="link" onClick={onCourse}>
          Take the 16-lesson course
        </button>
        <span aria-hidden="true"> · </span>
        <button className="link" onClick={onPlay}>
          Write your own SQL
        </button>
      </p>
    </section>
  );
}
