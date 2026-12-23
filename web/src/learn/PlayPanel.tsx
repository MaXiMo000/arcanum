import { useState } from "react";
import { ApiError, type ImportRequest, type SessionName, type SessionTxn, type TableInfo } from "../api";
import { formatValue } from "../format";
import { EXAMPLE_GROUPS, EXAMPLES } from "../examples";
import { CHALLENGES } from "./challenges";
import { Editor } from "./Editor";
import { ImportCsv } from "./ImportCsv";
import { isWaiting, type Outcome, type Waiting } from "./outcome";
import { rovingKeys } from "../components/rovingKeys";

export const SECOND_SESSION_SQL = "SELECT id, name, city FROM customers WHERE id = 1;";

interface Props {
  two: boolean;
  onTwo: (two: boolean) => void;
  sqlB: string;
  onSqlB: (sql: string) => void;
  onShare: () => void;
  sql: string;
  onSql: (sql: string) => void;
  onRun: (sql: string, session: SessionName) => Promise<Outcome | ApiError | Waiting | null>;
  onCancel: (ticket: string) => void;
  sessions: Record<SessionName, SessionTxn> | null;
  maxSqlBytes: number | null;
  sessionId: string | null;
  onImport: (request: ImportRequest, session: SessionName) => Promise<Outcome | ApiError | Waiting | null>;
  maxImportBytes: number | null;
  disabled: boolean;
  completed: Record<string, number>;
  tables: TableInfo[];
  /** The doctor's error span in the current text, if the last run failed on it. */
  error: { pos: number; end: number } | null;
}

/** One line about what a run did: its statements' statuses and the first value, or the error. */
function summary(result: Outcome | ApiError | null): { text: string; error: boolean } | null {
  if (!result) return null;
  if (result instanceof ApiError) return { text: `${result.body.type}: ${result.body.message}`, error: true };
  const parts = result.results.map((r) => {
    const first = r.rows[0]?.map(formatValue).join(", ");
    return r.columns.length && r.row_total ? `${r.status} → ${first}${r.row_total > 1 ? ", …" : ""}` : r.status;
  });
  return { text: parts.join(" · "), error: false };
}

export function PlayPanel(props: Props) {
  const { sql, onSql, onRun, sessions, maxSqlBytes, disabled, completed, tables, error } = props;
  const { two, onTwo: setTwo, sqlB, onSqlB: setSqlB } = props;
  const [showHints, setShowHints] = useState(false);
  const [importing, setImporting] = useState(false);
  const done = CHALLENGES.filter((c) => c.id in completed).length;

  return (
    <section className="side surface" aria-label="Playground">
      <header className="course-head">
        <p className="eyebrow">Playground</p>
        <h2>Write any SQL</h2>
        <p className="muted">
          Joins, subqueries, CTEs, window functions, transactions. Ctrl+Enter runs it; names complete as you type. Every run is
          checked by the advisor, and mistakes go to the doctor.
        </p>
      </header>
      <div className="play-tools">
      <div className="segmented small sessions-toggle" role="radiogroup" aria-label="Sessions" onKeyDown={rovingKeys}>
        <button role="radio" aria-checked={!two} tabIndex={two ? -1 : 0} className={!two ? "active" : ""} onClick={() => setTwo(false)}>
          One session
        </button>
        <button role="radio" aria-checked={two} tabIndex={two ? 0 : -1} className={two ? "active" : ""} onClick={() => setTwo(true)}>
          Two sessions
        </button>
      </div>
      <button
        className="button ghost small"
        onClick={props.onShare}
        disabled={disabled}
        title="Copy a link that opens this query on a database set up the way yours is"
      >
        ⤴ Share
      </button>
      <button className="button ghost small" onClick={() => setImporting((v) => !v)} disabled={disabled} aria-expanded={importing}>
        ⇪ Import CSV
      </button>
      </div>
      {importing && (
        <ImportCsv
          sessionId={props.sessionId}
          maxBytes={props.maxImportBytes}
          tables={tables}
          onImport={async (request) => {
            const result = await props.onImport(request, "A");
            if (result && !(result instanceof ApiError)) setImporting(false);
            return result instanceof ApiError ? result.message : null;
          }}
          onClose={() => setImporting(false)}
        />
      )}
      {two && (
        <p className="muted small">
          Two connections to the same database, like two terminals running psql. BEGIN in one, change a row, and see what the
          other one sees.
        </p>
      )}
      <SessionEditor
        name="A"
        label={two ? "Session A" : null}
        sql={sql}
        onSql={onSql}
        onRun={onRun}
        onCancel={props.onCancel}
        txn={sessions?.A ?? null}
        maxSqlBytes={maxSqlBytes}
        disabled={disabled}
        tables={tables}
        error={error}
      />
      {two && (
        <SessionEditor
          name="B"
          label="Session B"
          sql={sqlB}
          onSql={setSqlB}
          onRun={onRun}
          onCancel={props.onCancel}
          txn={sessions?.B ?? null}
          maxSqlBytes={maxSqlBytes}
          disabled={disabled}
          tables={tables}
          error={null}
        />
      )}
      <h3 className="section-title">Try one</h3>
      {EXAMPLE_GROUPS.map((group) => (
        <div key={group} className="example-group" role="group" aria-label={`Example queries: ${group}`}>
          <span className="example-group-name">{group}</span>
          <div className="examples">
            {EXAMPLES.filter((e) => e.group === group).map((example) => (
              <button key={example.label} className="chip" title={example.hint} onClick={() => onSql(example.sql)}>
                {example.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="section-row">
        <h3 className="section-title">
          Challenges <span className="muted">{done}/{CHALLENGES.length}</span>
        </h3>
        <button className="link small" onClick={() => setShowHints(!showHints)} aria-expanded={showHints}>
          {showHints ? "hide hints" : "show hints"}
        </button>
      </div>
      <ul className="challenges">
        {CHALLENGES.map((c) => {
          const complete = c.id in completed;
          return (
            <li key={c.id} className={`challenge ${complete ? "complete" : ""}`}>
              <span className="challenge-mark" aria-hidden="true">
                {complete ? "★" : "☆"}
              </span>
              <div>
                <strong>{c.title}</strong>
                <span className="visually-hidden">{complete ? " (completed)" : " (not yet)"}</span>
                <p>{c.goal}</p>
                {showHints && !complete && <p className="challenge-hint">{c.hint}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SessionEditor({ name, label, sql, onSql, onRun, onCancel, txn, maxSqlBytes, disabled, tables, error }: {
  name: SessionName;
  label: string | null;
  sql: string;
  onSql: (sql: string) => void;
  onRun: (sql: string, session: SessionName) => Promise<Outcome | ApiError | Waiting | null>;
  onCancel: (ticket: string) => void;
  txn: SessionTxn | null;
  maxSqlBytes: number | null;
  disabled: boolean;
  tables: TableInfo[];
  error: { pos: number; end: number } | null;
}) {
  const [running, setRunning] = useState(false);
  const [last, setLast] = useState<{ text: string; error: boolean } | null>(null);
  const [waiting, setWaiting] = useState<Waiting["waiting"] | null>(null);
  const tooLong = maxSqlBytes !== null && new TextEncoder().encode(sql).length > maxSqlBytes;

  const run = async () => {
    if (running || disabled || tooLong || !sql.trim()) return;
    setRunning(true);
    try {
      const result = await onRun(sql, name);
      if (isWaiting(result)) {
        // The statement queues behind another transaction's lock, as in PostgreSQL; the other
        // session stays free to commit or roll back.
        setWaiting(result.waiting);
        setLast(null);
        setLast(summary(await result.done));
        setWaiting(null);
      } else {
        setLast(summary(result));
      }
    } finally {
      setRunning(false);
      setWaiting(null);
    }
  };

  return (
    <div className={label ? `session-box s-${name}` : ""}>
      {label && (
        <div className="session-head">
          <span className={`session-badge s-${name}`}>
            <span aria-hidden="true">{name}</span> {label}
          </span>
          <span className="muted small">
            {txn?.xid ? `transaction ${txn.xid} · ${txn.isolation?.toLowerCase()}` : "no transaction: each statement commits"}
          </span>
        </div>
      )}
      <label className="visually-hidden" htmlFor={`sql-editor-${name}`}>
        SQL for {label ?? "the playground"}
      </label>
      <Editor id={`sql-editor-${name}`} value={sql} onChange={onSql} onRun={() => void run()} tables={tables} error={error} />
      <div className="run-row">
        <button className="button primary" onClick={() => void run()} disabled={disabled || running || tooLong}>
          {waiting ? "Waiting…" : running ? "Running…" : label ? `Run in ${name}` : "Run"}
        </button>
        {waiting && (
          <button className="button ghost small" onClick={() => onCancel(waiting.ticket)}>
            Cancel
          </button>
        )}
        {tooLong && <span className="muted small">SQL is limited to {maxSqlBytes?.toLocaleString()} bytes</span>}
      </div>
      {waiting && (
        <p className="session-last small waiting" role="status">
          <span className="spinner" aria-hidden="true" />
          {` Waiting for ${waiting.what}, held by transaction ${waiting.holder} of session ${waiting.holder_session}. `}
          It goes ahead as soon as that transaction commits or rolls back.
        </p>
      )}
      {label && last && !waiting && <p className={`session-last small ${last.error ? "error" : ""}`}>{last.text}</p>}
    </div>
  );
}
