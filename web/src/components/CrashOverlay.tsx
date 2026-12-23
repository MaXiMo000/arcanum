import type { CrashSummary } from "../api";
import type { CrashPhase } from "../feed";
import { plural } from "../learn/outcome";

interface Props {
  phase: CrashPhase;
  summary: CrashSummary | null;
  error: string | null;
  onClose: () => void;
}

const ORDER = ["writing", "crashed", "recovering", "done"] as const;
const STEPS = ["Writing", "Power cut", "Replaying the log", "Checking the data"];

function now(phase: CrashPhase): string {
  switch (phase.phase) {
    case "writing":
      return phase.batches
        ? `${plural(phase.batches, "transaction")} of 25 rows committed so far…`
        : "Committing transactions of 25 rows each…";
    case "crashed":
      return "The engine stopped dead in the middle of the next transaction: the buffer pool's pages are gone.";
    case "recovering":
      return `A fresh engine opens the database and replays ${plural(phase.frames, "committed log frame")}.`;
    default:
      return "Checking that every acknowledged commit is back, and the interrupted one all or nothing…";
  }
}

function verdict(summary: CrashSummary): string {
  if (summary.acknowledged_rows === undefined) return `Recovered, replaying ${plural(summary.recovered_frames, "log frame")}.`;
  const interrupted = summary.in_flight_committed
    ? "had just committed, so it is there whole"
    : "never committed, so it is gone whole";
  return `${summary.acknowledged_rows.toLocaleString()} rows acknowledged before the crash, `
    + `${summary.rows_after_recovery?.toLocaleString()} after recovery, ${plural(summary.recovered_frames, "log frame")} `
    + `replayed. The interrupted transaction (${summary.in_flight_rows} rows) ${interrupted}.`;
}

/** The crash demo's progress, as a strip across the top of the stage, so the engine stays in view below it: the
 * log filling, the buffer pool emptying when the power goes, the log replaying. */
export function CrashOverlay({ phase, summary, error, onClose }: Props) {
  const finished = (phase.phase === "done" || phase.phase === "idle") && (summary !== null || error !== null);
  const reached = phase.phase === "idle" ? (finished ? 4 : 0) : ORDER.indexOf(phase.phase) + 1;

  return (
    <section className="crash-strip" aria-labelledby="crash-title">
      <div className="crash-strip-head">
        <h2 id="crash-title">
          <span aria-hidden="true">⏻</span> Pulling the plug
        </h2>
        <ol className="crash-steps">
          {STEPS.map((title, index) => (
            <li key={title}
              className={`crash-step ${reached > index ? "reached" : ""} ${reached === index + 1 && !finished ? "current" : ""}`}>
              <span className="step-dot" aria-hidden="true" />
              {title}
            </li>
          ))}
        </ol>
        <button className="button small" onClick={onClose} disabled={!finished}>
          {finished ? "Close" : "Recovering…"}
        </button>
      </div>
      {error && <p className="error-box" role="alert">{error}</p>}
      {/* One live region for the whole demo, so each phase and the verdict are read out as they arrive. */}
      <div role="status">
        {finished && summary ? (
          <p className={`crash-result ${summary.consistent === false ? "bad" : "good"}`}>
            <strong>{summary.consistent === false ? "Inconsistent state detected." : "No committed data lost."}</strong>{" "}
            {verdict(summary)}
          </p>
        ) : (
          !error && <p className="crash-now">{now(phase)}</p>
        )}
      </div>
    </section>
  );
}
