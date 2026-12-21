import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const inputPath = resolve(root, "results/validation-3m.json");
const outputPath = resolve(here, "../public/trace.json");

const WINDOW_START = -2;
const WINDOW_END = 7;

const raw = JSON.parse(readFileSync(inputPath, "utf8"));
const r = (n) => Math.round(n * 10000) / 10000;

function extractRun(run) {
  const origin = run.migration_start_s;
  const requests = run.records
    .map((rec) => {
      const s = rec.scheduled - origin;
      const e = rec.ended - origin;
      if (e < WINDOW_START || s > WINDOW_END) return null;
      return [rec.kind === "write" ? 0 : 1, r(s), r(e)];
    })
    .filter(Boolean);

  const locks = run.lock_samples
    .map((sample) => {
      const t = sample.t - origin;
      if (t < WINDOW_START - 0.2 || t > WINDOW_END + 0.2) return null;
      return [r(t), sample.waiting_sessions, sample.lock_modes || ""];
    })
    .filter(Boolean);

  return {
    run: run.run,
    mode: run.mode,
    durationS: r(run.migration_duration_s),
    indexSize: run.index_size,
    write: {
      scheduledDuringMigration: run.write.scheduled_during_migration,
      completedDuringMigration: run.write.completed_during_migration,
      baselineP95Ms: r(run.write.baseline_p95_ms),
      p95Ms: r(run.write.p95_ms),
      peakInflight: run.write.peak_inflight,
    },
    read: {
      scheduledDuringMigration: run.read.scheduled_during_migration,
      completedDuringMigration: run.read.completed_during_migration,
      p95Ms: r(run.read.p95_ms),
      peakInflight: run.read.peak_inflight,
    },
    peakWaitingSessions: run.peak_waiting_sessions,
    // Compact tuple: [kind (0=write, 1=read), scheduled_s, ended_s] relative to migration start.
    requests,
    // Compact tuple: [t_s, waiting_sessions, lock_modes] relative to migration start.
    locks,
  };
}

const normalRun = raw.runs.find((item) => item.run === 1 && item.mode === "normal");
const concurrentRun = raw.runs.find((item) => item.run === 2 && item.mode === "concurrent");

if (!normalRun || !concurrentRun) {
  throw new Error("Expected run 1 (normal) and run 2 (concurrent) in validation-3m.json");
}

const out = {
  meta: {
    postgresVersion: raw.seed.postgres_version,
    rows: raw.seed.rows,
    tableSize: raw.seed.table_size,
    writeRate: raw.config.write_rate,
    readRate: raw.config.read_rate,
    cpuCount: raw.machine.cpu_count,
    windowStartS: WINDOW_START,
    windowEndS: WINDOW_END,
  },
  medians: {
    normal: {
      durationS: r(raw.medians.normal.migration_duration_s),
      writeP95Ms: r(raw.medians.normal.write_p95_ms),
      peakInflightWrites: raw.medians.normal.peak_inflight_writes,
      readP95Ms: r(raw.medians.normal.read_p95_ms),
    },
    concurrent: {
      durationS: r(raw.medians.concurrent.migration_duration_s),
      writeP95Ms: r(raw.medians.concurrent.write_p95_ms),
      peakInflightWrites: raw.medians.concurrent.peak_inflight_writes,
      readP95Ms: r(raw.medians.concurrent.read_p95_ms),
    },
  },
  normal: extractRun(normalRun),
  concurrent: extractRun(concurrentRun),
};

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, JSON.stringify(out));
console.log(
  `wrote ${outputPath} (${(Buffer.byteLength(JSON.stringify(out)) / 1024).toFixed(1)} KB): ` +
    `normal=${out.normal.requests.length} req / ${out.normal.locks.length} locks, ` +
    `concurrent=${out.concurrent.requests.length} req / ${out.concurrent.locks.length} locks`
);
