import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { EngineState } from "./api";
import { useChallenges } from "./app/useChallenges";
import { useClassroomSync } from "./app/useClassroomSync";
import { useCrashDemo } from "./app/useCrashDemo";
import { usePlayground } from "./app/usePlayground";
import { usePreferences } from "./app/usePreferences";
import { useReplay } from "./app/useReplay";
import { useStatements, type Pane } from "./app/useStatements";
import { useToasts } from "./app/useToasts";
import { ClassDialog } from "./components/ClassDialog";
import { ClassFeed } from "./components/ClassFeed";
import { CrashOverlay } from "./components/CrashOverlay";
import { EngineMap, type MapFocus } from "./components/EngineMap";
import { Inspector } from "./components/Inspector";
import { FirstMinute } from "./components/FirstMinute";
import { Labs } from "./components/Labs";
import { StoryBar } from "./components/StoryBar";
import { Timeline } from "./components/Timeline";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { FLASH_MS, useEngineFeed } from "./feed";
import { usePlanHistory } from "./flow/planHistory";
import type { PageOwner } from "./format";
import { LessonPanel } from "./learn/LessonPanel";
import type { InspectorTab, Step } from "./learn/lessons";
import { PlayPanel } from "./learn/PlayPanel";
import { useProgress } from "./learn/progress";
import type { StageProps } from "./stage";
import { useClassroom } from "./useClassroom";
import { useSession } from "./useSession";

// The 3D view (three.js) is a separate download, fetched the first time someone opens it.
const Vault = lazy(() => import("./vault/Vault"));

/** The tree shown until the viewer picks one; fixed once, so tables created later do not steal the view. */
function firstTable(state: EngineState): string | null {
  return state.trees.find((t) => t.kind === "table")?.name ?? null;
}

export default function App() {
  const session = useSession();
  const { sessionId, state, startError, start: startSession, lost: onSessionGone, refresh } = session;
  const { theme, toggleTheme, mode, setMode, view, setView, use2d, guideOpen, showGuide, hideGuide } = usePreferences();
  const { toasts, notify, dismiss: dismissToast } = useToasts();
  const { progress, markStep, unlock, open } = useProgress();
  const classroom = useClassroom();
  const plans = usePlanHistory();
  const [selectedTree, setSelectedTree] = useState<string | null>(null); // set to the first table on load
  const [tab, setTab] = useState<InspectorTab>("explain");
  const [mapFocus, setMapFocus] = useState<MapFocus>(null);
  const [classOpen, setClassOpen] = useState(false);
  const [pane, setPane] = useState<Pane>("side");
  const [guideMoved, setGuideMoved] = useState(false); // on a phone: the guide has a new caption while another pane shows

  useClassroomSync({
    classroom,
    mode,
    setMode,
    lesson: progress.lesson,
    step: progress.step,
    open,
    showLesson: () => setPane("side"),
  });
  const playground = usePlayground({ session, setMode, notify });
  const judge = useChallenges(progress.challenges, unlock, notify);
  const run = useStatements({
    session,
    mode,
    setMode,
    setPlaySql: playground.setSql,
    judge,
    publish: classroom.publish,
    recordPlan: plans.record,
    setSelectedTree,
    setMapFocus,
    setTab,
    setPane,
  });
  const { runError, measuring, execute, runQuery } = run;

  // Show the first table once the database is there; later tables do not steal the view.
  useEffect(() => {
    if (state) setSelectedTree((name) => name ?? firstTable(state));
  }, [state]);

  const { feed, pending, speed, setSpeed, skip, connection, clearCrash, startCrash, syncPool } = useEngineFeed(
    sessionId,
    onSessionGone,
    refresh,
  );
  const flashMs = FLASH_MS[speed];
  useEffect(() => {
    if (state) syncPool(state.pager.cached, state.pager.pool_size);
  }, [state, syncPool]);
  useEffect(() => {
    document.documentElement.style.setProperty("--flash-ms", `${flashMs}ms`);
  }, [flashMs]);

  const recording = feed.recording;
  const { replay, index: replayIndex, setIndex: setReplayIndex, playing: replaying, setPlaying: setReplaying } =
    useReplay(recording, flashMs);
  const shown = replay?.feed ?? feed;

  const crashDemo = useCrashDemo({ idRef: session.idRef, state, refresh, phase: feed.crash.phase, startCrash, clearCrash,
    judge });
  const crash = crashDemo.crash;
  const crashReplaying = feed.crash.phase !== "idle" && feed.crash.phase !== "done"; // the stage is still showing one

  const owners = useMemo(() => {
    const map = new Map<number, PageOwner>();
    state?.trees.forEach((tree, i) => {
      const color = tree.kind === "catalog" ? 7 : (i - 1) % 7;
      for (const node of tree.nodes) map.set(node.page, { tree: tree.name, color, leaf: node.leaf });
      for (const page of tree.toast_pages ?? []) map.set(page, { tree: tree.name, color, leaf: false, overflow: true });
    });
    return map;
  }, [state]);

  // The doctor's error span, mapped into the editor text (a rerun is the tail of the script).
  const playSql = playground.sql;
  const doctor = runError?.error.body.doctor;
  const errorOffset = runError && playSql.endsWith(runError.sql) ? playSql.length - runError.sql.length : -1;
  const errorSpan =
    doctor?.pos != null && errorOffset >= 0
      ? { pos: errorOffset + doctor.pos, end: errorOffset + (doctor.end ?? doctor.pos + 1) }
      : null;

  if (startError && !sessionId) {
    return (
      <main className="centered">
        <div className="surface start-error" role="alert">
          <h1>Arcanum</h1>
          <p>Could not start a session: {startError}.</p>
          <button className="button primary" onClick={() => void startSession(false)}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  const stageProps: StageProps | null = state && {
    trees: state.trees,
    selected: selectedTree,
    onSelect: setSelectedTree,
    feed: shown,
    flashMs,
    state,
    owners,
  };
  const stage =
    view === "lab" ? (
      <Labs sessionId={sessionId} limits={state?.limits.labs ?? null} />
    ) : stageProps && view === "3d" ? (
      <Suspense fallback={<div className="stage-loading">Loading the 3D view…</div>}>
        <Vault {...stageProps} onUnavailable={use2d} />
      </Suspense>
    ) : stageProps ? (
      <EngineMap {...stageProps} focus={mapFocus} marker={replay?.marker ?? null} />
    ) : (
      <div className="stage-loading" aria-busy="true">
        Opening your database…
      </div>
    );

  return (
    <>
      <TopBar
        mode={mode}
        onMode={setMode}
        view={view}
        onView={setView}
        speed={speed}
        onSpeed={setSpeed}
        connection={connection}
        sessions={state?.sessions ?? null}
        onCrash={() => void crash()}
        crashDisabled={!sessionId || crashDemo.open}
        theme={theme}
        onTheme={toggleTheme}
        onAbout={showGuide}
        classLabel={
          classroom.room?.role === "teacher"
            ? `Teaching ${classroom.room.code} · ${classroom.room.students}${classroom.room.questions.length ? ` · ${classroom.room.questions.length} ?` : ""}`
            : classroom.room?.role === "student"
              ? `Class ${classroom.room.code}`
              : null
        }
        onClass={() => setClassOpen(true)}
      />
      {classOpen && (
        <ClassDialog
          room={classroom.room}
          error={classroom.error}
          onTeach={classroom.teach}
          onFollow={classroom.follow}
          onLeave={classroom.leave}
          onDismiss={classroom.dismiss}
          onClose={() => setClassOpen(false)}
        />
      )}
      <div className="shell" data-pane={pane}>
        <div className="side-column">
        {guideOpen && (
          <FirstMinute
            ready={!!sessionId}
            replaying={crashReplaying}
            run={(sql) => {
              setPane("stage"); // on a phone, show the engine at work
              return runQuery(sql).finally(() => setGuideMoved(true));
            }}
            crash={() => {
              setPane("stage");
              return crash().finally(() => setGuideMoved(true));
            }}
            onHide={hideGuide}
            onCourse={() => {
              setMode("learn");
              open(null);
              hideGuide();
            }}
            onPlay={() => {
              setMode("play");
              hideGuide();
            }}
          />
        )}
        {classroom.room?.role === "student" && (
          <ClassFeed
            room={classroom.room}
            busy={!sessionId || measuring}
            onOpen={(sql) => {
              playground.setSql(sql);
              setMode("play");
            }}
            onRun={(sql) => {
              playground.setSql(sql);
              setMode("play");
              setPane("stage");
              void runQuery(sql);
            }}
            onLeave={() => void classroom.leave()}
            onAsk={classroom.ask}
            onLockstep={classroom.setLockstep}
            onGoTo={(lesson) => {
              setMode("learn");
              open(lesson.id, lesson.step);
            }}
          />
        )}
        {mode === "learn" ? (
          <LessonPanel
            progress={progress}
            onOpen={open}
            onPassed={markStep}
            run={(sql: string, step: Step) => execute(sql, step.focus, step.session)}
            crash={crash}
            state={state}
            busy={!sessionId || crashDemo.open}
            onTryInPlayground={(sql) => {
              playground.setSql(sql);
              setMode("play");
            }}
          />
        ) : (
          <PlayPanel
            sql={playSql}
            onSql={playground.setSql}
            onRun={(sql, session) => {
              setPane("stage"); // on a phone, show the engine at work
              return execute(sql, undefined, session);
            }}
            onCancel={run.cancelWait}
            two={playground.two}
            onTwo={playground.setTwo}
            sqlB={playground.sqlB}
            onSqlB={playground.setSqlB}
            onShare={() => void playground.share()}
            sessions={state?.sessions ?? null}
            maxSqlBytes={state?.limits.max_sql_bytes ?? null}
            sessionId={sessionId}
            onImport={run.importCsv}
            maxImportBytes={state?.limits.max_import_bytes ?? null}
            disabled={!sessionId || measuring}
            completed={progress.challenges}
            tables={state?.tables ?? []}
            error={errorSpan}
          />
        )}
        </div>
        <main className="stage surface" aria-label="The database">
          {crashDemo.open && (
            <CrashOverlay phase={feed.crash} summary={crashDemo.summary} error={crashDemo.error} onClose={crashDemo.close} />
          )}
          {stage}
          <StoryBar
            starting={!sessionId}
            outcome={run.outcome}
            onExplain={() => {
              setTab("explain");
              setPane("inspector");
            }}
          />
          <Timeline
            recording={recording}
            index={replayIndex}
            onIndex={setReplayIndex}
            playing={replaying}
            onPlaying={setReplaying}
          />
        </main>
        <Inspector
          tab={tab}
          onTab={setTab}
          outcome={run.outcome}
          error={runError}
          feed={feed}
          pending={pending}
          onSkip={skip}
          comparison={run.comparison}
          onApply={run.applyFix}
          onRun={run.runReported}
          report={state?.indexes ?? null}
          planHistory={plans.history}
          onFix={run.fixError}
          busy={!sessionId || measuring || crashDemo.open}
        />
      </div>
      <nav className="pane-nav" aria-label="Show">
        {(
          [
            ["side", mode === "learn" ? "Lesson" : "SQL", "✎"],
            ["stage", view === "lab" ? "Labs" : "Database", "◈"],
            ["inspector", "Details", "☰"],
          ] as const
        ).map(([id, label, icon]) => (
          <button key={id} className={pane === id ? "active" : ""} aria-pressed={pane === id} onClick={() => {
            setPane(id);
            if (id === "side") setGuideMoved(false);
            window.scrollTo({ top: 0 });
          }}>
            <span aria-hidden="true">{icon}</span>
            {label}
            {id === "inspector" && runError && <PaneAlert text="an error to read" />}
            {id === "side" && guideOpen && guideMoved && !crashReplaying && pane !== "side" && (
              <PaneAlert text="the guide's next step" tone="next" />
            )}
          </button>
        ))}
      </nav>
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}

/** A dot on a phone's pane button, with its meaning for screen readers. */
function PaneAlert({ text, tone }: { text: string; tone?: "next" }) {
  return (
    <>
      <i className={`pane-alert ${tone ?? ""}`} aria-hidden="true" />
      <span className="visually-hidden">: {text}</span>
    </>
  );
}
