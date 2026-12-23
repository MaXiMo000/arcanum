import { STATIC, type SessionName, type SessionTxn } from "../api";
import type { Connection, Speed } from "../feed";
import { rovingKeys } from "./rovingKeys";

export type View = "2d" | "3d" | "lab";
export type Mode = "learn" | "play";

interface Props {
  mode: Mode;
  onMode: (mode: Mode) => void;
  view: View;
  onView: (view: View) => void;
  speed: Speed;
  onSpeed: (speed: Speed) => void;
  connection: Connection;
  sessions: Record<SessionName, SessionTxn> | null;
  onCrash: () => void;
  crashDisabled: boolean;
  theme: "light" | "dark";
  onTheme: () => void;
  onAbout: () => void;
  /** What the class button says while teaching or following a class; null when in none. */
  classLabel: string | null;
  onClass: () => void;
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label} onKeyDown={rovingKeys}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          aria-label={o.label}
          title={o.hint}
          className={value === o.value ? "active" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function TopBar(p: Props) {
  return (
    <header className="topbar">
      <button className="brand" onClick={p.onAbout} aria-label="About Arcanum">
        <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
          <rect width="32" height="32" rx="6" className="brand-tile" />
          <g className="brand-mark" fill="none" strokeWidth="2.2" strokeLinecap="round">
            <rect x="11" y="5" width="10" height="6" rx="1.5" />
            <rect x="3.5" y="21" width="9" height="6" rx="1.5" />
            <rect x="19.5" y="21" width="9" height="6" rx="1.5" />
            <path d="M14 11 8 21M18 11l6 10" />
          </g>
        </svg>
        <span className="brand-name">Arcanum</span>
      </button>
      <Segmented<Mode>
        label="Mode"
        value={p.mode}
        onChange={p.onMode}
        options={[
          { value: "learn", label: "Learn", hint: "Guided lessons" },
          { value: "play", label: "Play", hint: "Write any SQL and take on challenges" },
        ]}
      />
      <div className="topbar-spacer" />
      <span className={`status-pill ${p.connection}`} role="status" title="Live connection to your database">
        <i aria-hidden="true" />
        <span className="pill-text">{p.connection === "live" ? "live" : p.connection}</span>
      </span>
      {Object.entries(p.sessions ?? {}).map(([name, s]) =>
        s.xid === null ? null : (
          <span
            key={name}
            className={`status-pill txn s-${name}`}
            role="status"
            title={`Session ${name} has transaction ${s.xid} open (${s.isolation}); it is waiting for COMMIT or ROLLBACK`}
          >
            {name}
            <span className="pill-long"> · txn</span> {s.xid}
          </span>
        ),
      )}
      <span className="topbar-break" aria-hidden="true" />
      <Segmented<View>
        label="View"
        value={p.view}
        onChange={p.onView}
        options={[
          { value: "2d", label: "Map", hint: "The engine map: tree, buffer pool and disk" },
          { value: "3d", label: "3D", hint: "The tree in 3D" },
          { value: "lab", label: "Labs", hint: "Experiments: storage engines, buffer pool policies, replication, scaling" },
        ]}
      />
      <Segmented<Speed>
        label="Playback speed"
        value={p.speed}
        onChange={p.onSpeed}
        options={[
          { value: "instant", label: "Instant", hint: "Show the end state straight away" },
          { value: "normal", label: "Normal", hint: "Replay events quickly" },
          { value: "slow", label: "Slow", hint: "Slow motion: a few events per second" },
        ]}
      />
      {!STATIC && ( // classrooms live on the API server
        <button className={`button ghost small class-button ${p.classLabel ? "active" : ""}`} onClick={p.onClass}
          title="Teach a class, or follow one with its code">
          <span aria-hidden="true">◎</span> <span className="class-label">{p.classLabel ?? "Class"}</span>
        </button>
      )}
      <button className="icon-button" onClick={p.onTheme} aria-label={`Switch to ${p.theme === "dark" ? "light" : "dark"} theme`}>
        {p.theme === "dark" ? "☀" : "☾"}
      </button>
      <button className="button danger plug" onClick={p.onCrash} disabled={p.crashDisabled} aria-label="Pull the plug"
        title="Pull the plug: kill the engine mid-write and watch it recover">
        <span aria-hidden="true">⏻</span> <span className="plug-label">Pull the plug</span>
      </button>
    </header>
  );
}
