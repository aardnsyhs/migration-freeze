# Migration Freeze validation

Date: 2026-12-21
Verdict: PASS. The effect is large, repeatable, and visible without explanation.

## Question

Does a plain `CREATE INDEX` on a production-sized `orders` table create a
queue dramatic enough to carry a 30 to 45 second LinkedIn demo, compared
with `CREATE INDEX CONCURRENTLY`?

## Method

- PostgreSQL 16.2, embedded local instance, 4 CPU VM, tmpfs storage.
- `orders` seeded with synthetic rows: customer, status, total, timestamp,
  and a 128 character note. Index target:
  `(customer_id, status, created_at DESC)`.
- Open-loop traffic throughout: 80 writes/sec (one-row INSERT) and
  40 reads/sec (primary-key SELECT), starting 3 seconds before the index
  build and continuing 2 seconds after it.
- Separate read and write connection pools, so client pool starvation does
  not hide the database lock effect. Write pool capped at 50 connections:
  at most 50 sessions wait inside PostgreSQL, later arrivals queue in the
  application. Both count as in-flight from their scheduled time.
- Sequence per table size: normal, concurrent, concurrent, normal (ABBA),
  to reduce cache warm-up bias. Index dropped and table vacuumed between
  runs. Lock modes and waiting sessions sampled every 100 ms.
- Latency is measured from scheduled arrival time to completion, which is
  what a caller waiting on checkout experiences.

## Results, median of two runs per mode

### 1M rows, orders 214 MB, index 39 MB

| Mode | Index build | Writes completed during build | Peak in-flight writes | Write p95 | Read p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| CREATE INDEX | 1.07 s | 0 of 81 to 90 | 86.5 | 1,030 ms | 42 ms |
| CREATE INDEX CONCURRENTLY | 1.23 s | 94/95 and 101/101 | 2.5 | 14 ms | 15 ms |

### 3M rows, orders 642 MB, index 116 MB

| Mode | Index build | Writes completed during build | Peak in-flight writes | Write p95 | Read p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| CREATE INDEX | 3.60 s | 0 of 287 and 0 of 289 | 289 | 3,438 ms | 26 ms |
| CREATE INDEX CONCURRENTLY | 4.47 s | 352/352 and 362/362 | 3 | 19 ms | 25 ms |

Baseline write p95 before each build was about 2 ms. No request errored in
any run. During plain index builds, lock samples showed `ShareLock` granted
to the index build with `RowExclusiveLock` waiting for writers, and 50
sessions waiting on locks (the write pool cap). During concurrent builds,
zero sessions waited on locks and the build held
`ShareUpdateExclusiveLock`.

## Reading the result

- Plain `CREATE INDEX` does not slow writes down. It stops them for the
  whole build: zero of roughly 288 scheduled writes completed during the
  3M-row build, and the queue reached 289 in-flight requests.
- Reads keep working in both modes, as expected: the plain build's SHARE
  lock conflicts with writes, not reads. Read p95 rose only from CPU
  contention.
- The concurrent build costs about 24% more wall time at 3M rows
  (4.47 s vs 3.60 s) and keeps write p95 at 19 ms. That trade-off is the
  honest headline: pay 0.9 seconds of build time, avoid a 3.6 second
  checkout freeze.
- At 80 writes/sec the queue grows linearly with build time, so the demo
  scales with table size. A 3M-row table already freezes long enough to
  read on video without slow motion.

## Caveats before publishing numbers

- Local VM numbers with tmpfs storage. Absolute times will differ on real
  disks and production hardware; publish the setup and reproduction
  command with the numbers, and present them as this machine's result.
- Writes are single-row inserts and reads are primary-key lookups. Real
  checkout transactions touching several tables would queue the same way
  behind the lock, but their baseline latency differs.
- `CREATE INDEX CONCURRENTLY` has real costs to state in the write-up: it
  cannot run inside a transaction block, it waits for older transactions
  that could modify the table, and a failed build can leave an invalid
  index behind.
- Synthetic data with a 128 character note. Row width affects table size
  and therefore build time.

## Next scope if continued

1. Replay UI from the recorded traces: split screen, request lanes, queue
   counter, lock state. No SQL parser, no auth, no hosted database.
2. Docker Compose reproduction so anyone can rerun the benchmark.
3. Second scenario only after the first demo works: a migration that
   blocks reads too, for contrast.
4. Three posts: the freeze, the lock mechanism and trade-offs, then the
   repo with reproduction steps.

## Files

- `validate.py`: seed, traffic, migration, lock sampling, summary.
- `make_chart.py`: chart from the 3M-row traces.
- `results/validation-1m.json`, `results/validation-3m.json`: raw traces
  and per-run summaries.
- `results/migration-freeze-3m.png`: chart.
