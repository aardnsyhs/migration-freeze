// [kind (0=write, 1=read), scheduled_s, ended_s] relative to migration_start_s.
export type RequestTuple = [0 | 1, number, number];

// [t_s, waiting_sessions, lock_modes] relative to migration_start_s.
export type LockTuple = [number, number, string];

export interface RunTrace {
  run: number;
  mode: "normal" | "concurrent";
  durationS: number;
  indexSize: string;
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
    p95Ms: number;
    peakInflight: number;
  };
  peakWaitingSessions: number;
  requests: RequestTuple[];
  locks: LockTuple[];
}

export interface TraceBundle {
  meta: {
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
    normal: {
      durationS: number;
      writeP95Ms: number;
      peakInflightWrites: number;
      readP95Ms: number;
    };
    concurrent: {
      durationS: number;
      writeP95Ms: number;
      peakInflightWrites: number;
      readP95Ms: number;
    };
  };
  normal: RunTrace;
  concurrent: RunTrace;
}

export interface PanelSnapshot {
  inflightWrites: number;
  completedWrites: number;
  waitingSessions: number;
  progress: number;
  lockLabel: string;
  lockState: "idle" | "blocked" | "concurrent";
  buildActive: boolean;
}
