import { STATIC } from "../api";
import { headline } from "../explain/narrate";
import type { Outcome } from "../learn/outcome";

interface Props {
  /** The database is still opening (the picture is the seeded database, drawn ahead of time). */
  starting: boolean;
  outcome: Outcome | null;
  onExplain: () => void;
}

export function StoryBar({ starting, outcome, onExplain }: Props) {
  if (starting || !outcome) {
    return (
      <div className="storybar" aria-live="polite">
        <span className="muted">
          {!starting
            ? "Run a statement to see the engine at work."
            : STATIC
              ? "Starting the engine in your browser: Python, compiled to WebAssembly, is loading…"
              : "Opening your database…"}
        </span>
      </div>
    );
  }
  const first = outcome.sql.trim().split(/\s+/).slice(0, 8).join(" ");
  return (
    <div className="storybar" aria-live="polite">
      <code className="storybar-sql">{first.length < outcome.sql.trim().length ? `${first} …` : first}</code>
      <span className="storybar-stats">{headline(outcome)}</span>
      <button className="link small" onClick={onExplain}>
        What happened →
      </button>
    </div>
  );
}
