import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

const SCENARIOS = [
  {
    name: "index",
    input: resolve(root, "results/validation-3m.json"),
    output: resolve(here, "../public/trace-index.json"),
    windowStart: -2,
    windowEnd: 7,
  },
  {
    name: "not-null",
    input: resolve(root, "results/validation-not-null-3m.json"),
    output: resolve(here, "../public/trace-not-null.json"),
    windowStart: -1,
    windowEnd: 2.5,
  },
];

const r = (n) => Math.round(n * 10000) / 10000;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function extractRun(run, windowStart, windowEnd) {
  const origin = run.migration_start_s;
  const requests = run.records
    .map((rec) => {
      const s = rec.scheduled - origin;
      const e = rec.ended - origin;
      if (e < windowStart || s > windowEnd) return null;
      return [rec.kind === "write" ? 0 : 1, r(s), r(e)];
    })
    .filter(Boolean);

  const locks = run.lock_samples
    .map((sample) => {
      const t = sample.t - origin;
      if (t < windowStart - 0.2 || t > windowEnd + 0.2) return null;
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
      baselineP95Ms: r(run.read.baseline_p95_ms),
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

function modeMedians(raw, mode) {
  const subset = raw.runs.filter((item) => item.mode === mode);
  return {
    durationS: r(raw.medians[mode].migration_duration_s),
    writeP95Ms: r(raw.medians[mode].write_p95_ms),
    peakInflightWrites: raw.medians[mode].peak_inflight_writes,
    readP95Ms: r(raw.medians[mode].read_p95_ms),
    peakInflightReads: median(subset.map((item) => item.read.peak_inflight)),
    writesCompleted: median(subset.map((item) => item.write.completed_during_migration)),
    writesScheduled: median(subset.map((item) => item.write.scheduled_during_migration)),
    readsCompleted: median(subset.map((item) => item.read.completed_during_migration)),
    readsScheduled: median(subset.map((item) => item.read.scheduled_during_migration)),
    baselineWriteP95Ms: r(median(subset.map((item) => item.write.baseline_p95_ms))),
    baselineReadP95Ms: r(median(subset.map((item) => item.read.baseline_p95_ms))),
  };
}

for (const spec of SCENARIOS) {
  const raw = JSON.parse(readFileSync(spec.input, "utf8"));
  const normalRun = raw.runs.find((item) => item.run === 1 && item.mode === "normal");
  const concurrentRun = raw.runs.find((item) => item.run === 2 && item.mode === "concurrent");

  if (!normalRun || !concurrentRun) {
    throw new Error(`Expected run 1 (normal) and run 2 (concurrent) in ${spec.input}`);
  }

  const out = {
    meta: {
      scenario: spec.name,
      postgresVersion: raw.seed.postgres_version,
      rows: raw.seed.rows,
      tableSize: raw.seed.table_size,
      writeRate: raw.config.write_rate,
      readRate: raw.config.read_rate,
      cpuCount: raw.machine.cpu_count,
      windowStartS: spec.windowStart,
      windowEndS: spec.windowEnd,
    },
    medians: {
      normal: modeMedians(raw, "normal"),
      concurrent: modeMedians(raw, "concurrent"),
    },
    normal: extractRun(normalRun, spec.windowStart, spec.windowEnd),
    concurrent: extractRun(concurrentRun, spec.windowStart, spec.windowEnd),
  };

  const json = JSON.stringify(out);
  mkdirSync(dirname(spec.output), { recursive: true });
  writeFileSync(spec.output, json);
  console.log(
    `wrote ${spec.output} (${(Buffer.byteLength(json) / 1024).toFixed(1)} KB): ` +
      `normal=${out.normal.requests.length} req / ${out.normal.locks.length} locks, ` +
      `concurrent=${out.concurrent.requests.length} req / ${out.concurrent.locks.length} locks`
  );
}

rmSync(resolve(here, "../public/trace.json"), { force: true });
