export type ScenarioName = "index" | "not-null";

// [kind (0=write, 1=read), scheduled_s, ended_s] relative to migration_start_s.
export type RequestTuple = [0 | 1, number, number];

// [t_s, waiting_sessions, lock_modes] relative to migration_start_s.
export type LockTuple = [number, number, string];

export interface RunTrace {
  run: number;
  mode: "normal" | "concurrent";
  durationS: number;
  indexSize: string | null;
  write: {
    scheduledDuringMigration: number;
    completedDuringMigration: number;
    baselineP95Ms: number;
    p95Ms: number;
    peakInflight: number;
  };
  read: {
    scheduledDuringMigration: number;
    completedDuringMigration: number;
    baselineP95Ms: number;
    p95Ms: number;
    peakInflight: number;
  };
  peakWaitingSessions: number;
  requests: RequestTuple[];
  locks: LockTuple[];
}

export interface ModeMedians {
  durationS: number;
  writeP95Ms: number;
  peakInflightWrites: number;
  readP95Ms: number;
  peakInflightReads: number;
  writesCompleted: number;
  writesScheduled: number;
  readsCompleted: number;
  readsScheduled: number;
  baselineWriteP95Ms: number;
  baselineReadP95Ms: number;
}

export interface TraceBundle {
  meta: {
    scenario: ScenarioName;
    postgresVersion: string;
    rows: number;
    tableSize: string;
    writeRate: number;
    readRate: number;
    cpuCount: number;
    windowStartS: number;
    windowEndS: number;
  };
  medians: {
    normal: ModeMedians;
    concurrent: ModeMedians;
  };
  normal: RunTrace;
  concurrent: RunTrace;
}

export interface PanelSnapshot {
  inflightWrites: number;
  completedWrites: number;
  inflightReads: number;
  completedReads: number;
  waitingSessions: number;
  progress: number;
  lockLabel: string;
  lockState: "idle" | "blocked" | "concurrent";
  buildActive: boolean;
}
