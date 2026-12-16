// Running statements: SQL (or a CSV import) in one of the two database sessions, its outcome or error, waits for
// another session's lock, and the follow-ups the inspector offers: the advisor's fixes, measured before and after,
// and the doctor's corrections.
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Comparison } from "../advisor/Advisor";
import {
  api,
  ApiError,
  type AdviceFix,
  type EngineState,
  type ImportRequest,
  type QueryReply,
  type QueryResult,
  type QueryStats,
  type SessionName,
} from "../api";
import type { MapFocus } from "../components/EngineMap";
import type { RunError } from "../components/Results";
import type { Mode } from "../components/TopBar";
import type { InspectorTab } from "../learn/lessons";
import type { CheckContext, Outcome, Waiting } from "../learn/outcome";
import { CHANGES, type useSession } from "../useSession";

const EXPLAIN_PREFIX = /^\s*EXPLAIN\s+(ANALYZE\s+)?/i;
const SCHEMA_CHANGE = /^\s*(CREATE|DROP|ALTER)\b/i; // a fix for one of these runs once, with no before/after
const WAIT_POLL_MS = 400; // how often a waiting statement's ticket is checked

/** The part of the shell shown on phones and portrait tablets (CSS ignores it when wider). */
export type Pane = "side" | "stage" | "inspector";

/** The tree a query read first (an index scan reads the index's own tree), so the map can follow it. */
function treeRead(results: QueryResult[]): string | null {
  for (const result of results) {
    const stack = result.plan ? [result.plan] : [];
    while (stack.length) {
      const node = stack.shift()!;
      if (node.operator.startsWith("TableScan")) return node.label.replace(/^TableScan(Backward)? /, "");
      const m = /^(?:IndexScan|IndexOnlyScan)(?:Backward)? (\S+) using (.+?) \(/.exec(node.label);
      if (m) return m[2] === "primary key" ? m[1]! : m[2]!;
      stack.push(...node.children);
    }
  }
  return null;
}

interface Options {
  session: ReturnType<typeof useSession>;
  mode: Mode;
  setMode: (mode: Mode) => void;
  setPlaySql: Dispatch<SetStateAction<string>>;
  judge: (ctx: CheckContext) => void;
  /** Sends a run to the classroom, when teaching. */
  publish: (sql: string, results: QueryResult[], failure?: string) => Promise<void>;
  recordPlan: (outcome: Outcome) => void;
  // Where the page points after a run.
  setSelectedTree: (tree: string) => void;
  setMapFocus: (focus: MapFocus) => void;
  setTab: (tab: InspectorTab) => void;
  setPane: Dispatch<SetStateAction<Pane>>;
}

export function useStatements(options: Options) {
  const { mode, setMode, setPlaySql, judge, recordPlan, setSelectedTree, setMapFocus, setTab, setPane } = options;
  const { idRef, setState, lost: onSessionGone, refresh, remember, unreplayable } = options.session;
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [runError, setRunError] = useState<RunError | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const outcomeIds = useRef(0);
  const publish = useRef(options.publish);
  publish.current = options.publish;
  const cancelled = useRef(new Set<string>());
  const cancelWait = useCallback((ticket: string) => void cancelled.current.add(ticket), []);

  /** Run SQL in one of the two database sessions; the outcome, or the error it failed with. */
  const execute = useCallback(
    async (
      sql: string,
      focus?: InspectorTab,
      session: SessionName = "A",
      /** Sends the work instead of running `sql` (a CSV import); `sql` then only describes it. */
      send?: (id: string) => Promise<QueryReply>,
    ): Promise<Outcome | ApiError | Waiting | null> => {
      const opened = idRef.current;
      if (!opened) return null;
      let id: string = opened; // replaced if the server forgot the session and a fresh one opens
      setRunError(null);
      setComparison(null);

      const fail = (e: unknown): ApiError => {
        if (e instanceof ApiError && e.status === 404) void onSessionGone();
        const error = e instanceof ApiError ? e : new ApiError(0, { type: "Error", message: String(e) });
        setRunError({ error, sql });
        setPane((p) => (p === "stage" ? "inspector" : p)); // the doctor's diagnosis is in the inspector
        void publish.current(sql, [], `${error.body.type}: ${error.message}`);
        setTab("explain");
        void refresh(); // earlier statements of the script, or the transaction, may have changed things
        return error;
      };

      const finish = async ({ results, stats }: { results: QueryResult[]; stats: QueryStats }): Promise<Outcome> => {
        let after: EngineState | null = null;
        try {
          after = await api.state(id);
          setState(after);
        } catch {
          // The outcome still stands without the fresh picture.
        }
        const next: Outcome = { id: ++outcomeIds.current, session, sql, results, stats, state: after };
        void publish.current(sql, results);
        recordPlan(next);
        if (results.some((r) => CHANGES.test(r.status))) {
          if (send) unreplayable();
          else remember([[session, sql]]);
        }
        setOutcome(next);
        const read = treeRead(results);
        if (read && after?.trees.some((t) => t.name === read)) setSelectedTree(read);
        // Pages and the log live on the stage now: point there, and tell the story in the inspector.
        setMapFocus(focus === "pages" ? "pool" : focus === "log" ? "log" : null);
        setTab(focus && focus !== "pages" && focus !== "log" ? focus : mode === "play" ? "results" : "explain");
        judge({ outcome: next, crash: null, state: after, earlier: () => undefined });
        return next;
      };

      const attempt = (sid: string) => (send ? send(sid) : api.query(sid, sql, session));
      try {
        let reply: QueryReply;
        try {
          reply = await attempt(id);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          // The server forgot this session (it restarted, or the session sat idle too long): open a fresh
          // database and run the statement there instead of showing the visitor an error.
          await onSessionGone();
          if (!idRef.current || idRef.current === id) throw e;
          id = idRef.current;
          reply = await attempt(id);
        }
        if (!reply.waiting) return await finish(reply);
        // A statement is waiting for another session's transaction: show the lock, then follow the
        // ticket until the holder finishes (or the wait is cancelled or times out).
        void refresh();
        const first = reply.waiting;
        const done = (async () => {
          try {
            while (reply.waiting) {
              await new Promise((resolve) => window.setTimeout(resolve, WAIT_POLL_MS));
              if (idRef.current !== id) return null;
              const ticket = reply.waiting.ticket;
              if (cancelled.current.delete(ticket)) reply = await api.cancel(id, ticket);
              else reply = await api.ticket(id, ticket);
            }
            return await finish(reply);
          } catch (e) {
            return fail(e);
          }
        })();
        return { waiting: first, done };
      } catch (e) {
        return fail(e);
      }
    },
    [idRef, setState, onSessionGone, refresh, remember, unreplayable, mode, judge, recordPlan, setSelectedTree,
      setMapFocus, setTab, setPane],
  );

  const runQuery = useCallback(
    async (sql: string, focus?: InspectorTab, session: SessionName = "A"): Promise<Outcome | null> => {
      let result = await execute(sql, focus, session);
      if (result && "waiting" in result) result = await result.done;
      return result instanceof ApiError ? null : result;
    },
    [execute],
  );

  const importCsv = useCallback(
    (request: ImportRequest, session: SessionName) =>
      execute(`-- CSV import into ${request.table}`, "results", session, (id) => api.importCsv(id, request, session)),
    [execute],
  );

  /** Run the advisor's fix, measuring the statement before and after it. */
  const applyFix = useCallback(
    async (fix: AdviceFix, result: QueryResult) => {
      const statement = result.statement.replace(EXPLAIN_PREFIX, "");
      setMeasuring(true);
      try {
        if (SCHEMA_CHANGE.test(statement)) {
          await runQuery(fix.sql, "advisor"); // a fix for a schema change (DROP INDEX): nothing to re-run and compare
          return;
        }
        const before = await runQuery(statement, "advisor");
        if (!before) return;
        let after: Outcome | null;
        if (fix.kind === "run") {
          if (!(await runQuery(fix.sql, "advisor"))) return;
          after = await runQuery(statement, "advisor");
        } else {
          const original = fix.original;
          if (original) setPlaySql((sql) => (sql.includes(original) ? sql.replace(original, fix.sql) : sql));
          after = await runQuery(fix.sql.replace(EXPLAIN_PREFIX, ""), "advisor");
        }
        if (!after) return;
        const measured = { label: fix.label, before, after };
        setComparison(measured);
        judge({ outcome: after, crash: null, state: after.state, earlier: () => undefined, comparison: measured });
      } finally {
        setMeasuring(false);
      }
    },
    [runQuery, judge, setPlaySql],
  );

  const runReported = useCallback((sql: string) => void runQuery(sql, "advisor"), [runQuery]);

  /** Apply the doctor's fix: correct the editor, then run what is left of the script. */
  const fixError = useCallback(
    (fixed: string, rerun: string) => {
      const failed = runError?.sql;
      setPlaySql((sql) => (failed && sql.endsWith(failed) ? sql.slice(0, sql.length - failed.length) + fixed : fixed));
      setMode("play");
      void runQuery(rerun);
    },
    [runError, runQuery, setPlaySql, setMode],
  );

  return {
    outcome,
    runError,
    comparison,
    measuring,
    execute,
    runQuery,
    importCsv,
    applyFix,
    runReported,
    fixError,
    cancelWait,
  };
}
