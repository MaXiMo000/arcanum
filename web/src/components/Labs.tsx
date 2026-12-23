// The labs: experiments that run the same workload several ways and compare what each one costs.
import { useState } from "react";
import { local, readStorage, writeStorage } from "../storage";
import { EngineLab } from "./EngineLab";
import { PoolLab } from "./PoolLab";
import { RaftLab } from "./RaftLab";
import { ScalingLab } from "./ScalingLab";
import { AccessLab } from "./AccessLab";
import { ShardingLab } from "./ShardingLab";
import { rovingKeys } from "./rovingKeys";

const LABS = [
  { id: "engines", label: "B+tree vs LSM tree", Lab: EngineLab },
  { id: "buffer-pool", label: "Buffer pool policies", Lab: PoolLab },
  { id: "replication", label: "Replication (Raft)", Lab: RaftLab },
  { id: "access", label: "Access methods", Lab: AccessLab },
  { id: "sharding", label: "Sharding", Lab: ShardingLab },
  { id: "scaling", label: "Scaling (TPC-H)", Lab: ScalingLab },
] as const;
type LabId = (typeof LABS)[number]["id"];
const LAB_KEY = "arcanum.lab";

export function Labs({ sessionId, limits }: { sessionId: string | null; limits: Record<string, Record<string, number>> | null }) {
  const [current, setCurrent] = useState<LabId>(() => LABS.find((l) => l.id === readStorage(local, LAB_KEY))?.id ?? "engines");
  const choose = (id: LabId) => {
    setCurrent(id);
    writeStorage(local, LAB_KEY, id);
  };
  return (
    <div className="labs">
      <div className="lab-tabs" role="tablist" aria-label="Labs" onKeyDown={rovingKeys}>
        {LABS.map((l) => (
          <button key={l.id} role="tab" id={`lab-tab-${l.id}`} aria-selected={current === l.id} tabIndex={current === l.id ? 0 : -1} aria-controls={`lab-${l.id}`}
            className={current === l.id ? "on" : ""} onClick={() => choose(l.id)}>
            {l.label}
          </button>
        ))}
      </div>
      {/* Both stay mounted so each keeps its settings and last result while the other is shown. */}
      {LABS.map(({ id, Lab }) => (
        <div key={id} role="tabpanel" id={`lab-${id}`} aria-labelledby={`lab-tab-${id}`} hidden={current !== id}>
          <Lab sessionId={sessionId} limits={limits?.[id] ?? null} />
        </div>
      ))}
    </div>
  );
}
