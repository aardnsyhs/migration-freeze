# Migration Freeze Report

Date: 2026-12-21

Two PostgreSQL lock-queue benchmarks run against a 3M-row `orders` table
under open-loop traffic (80 writes/sec, 40 reads/sec):

1. `CREATE INDEX` vs `CREATE INDEX CONCURRENTLY`
2. `SET NOT NULL` (direct) vs `CHECK ... NOT VALID` + `VALIDATE CONSTRAINT` + `SET NOT NULL` + `DROP CONSTRAINT`

## Method

- `orders` seeded with synthetic rows: customer, status, total, timestamp,
  and a 128-character note. For `not-null`, an extra `coupon_code text
  DEFAULT 'SAVE10'` column is added so mid-run inserts stay non-null.
- Open-loop traffic throughout: 80 writes/sec (one-row `INSERT`) and 40
  reads/sec (primary-key `SELECT`), starting 3 seconds before the migration
  and continuing 2 seconds after it.
- Separate read and write connection pools (`max_size=20` reads,
  `max_size=50` writes). At most 50 writers wait inside PostgreSQL; later
  arrivals queue in the application. Both count as in-flight from their
  scheduled time.
- ABBA sequence (`normal,concurrent,concurrent,normal`) to reduce cache
  warm-up bias. Between runs the migration is reverted and `VACUUM ANALYZE`
  plus `CHECKPOINT` run.
- Lock modes and waiting sessions are sampled every 100 ms. Latency is
  measured from scheduled arrival time to completion.

## Scenario 1: `CREATE INDEX` vs `CREATE INDEX CONCURRENTLY`

Environment: PostgreSQL 16.2, local embedded instance, 4 CPU VM, tmpfs
storage. Index target: `(customer_id, status, created_at DESC)`.

### 3M rows, orders 642 MB, index 116 MB (median of two runs per mode)

| Mode | Index build | Writes completed during build | Peak in-flight writes | Write p95 | Read p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `CREATE INDEX` | 3.60 s | 0 of ~288 (0/287 and 0/289) | 289 | 3,438 ms | 26 ms |
| `CREATE INDEX CONCURRENTLY` | 4.47 s | 352/352 and 362/362 | 3 | 19 ms | 25 ms |

Baseline write p95 before each build was about 2 ms. No request errored in
any run.

- Plain `CREATE INDEX` held `ShareLock` with `RowExclusiveLock` waiting for
  writers and 50 sessions waiting on locks (the write pool cap). Reads kept
  running because `ShareLock` does not conflict with `AccessShareLock`.
- `CREATE INDEX CONCURRENTLY` held `ShareUpdateExclusiveLock` with zero
  sessions waiting on locks. It took longer (4.47 s vs 3.60 s) and kept
  write p95 at 19 ms.

### 1M-row reference, orders 214 MB, index 39 MB

| Mode | Index build | Writes completed during build | Peak in-flight writes | Write p95 | Read p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `CREATE INDEX` | 1.07 s | 0 of 81 to 90 | 86.5 | 1,030 ms | 42 ms |
| `CREATE INDEX CONCURRENTLY` | 1.23 s | 94/95 and 101/101 | 2.5 | 14 ms | 15 ms |

## Scenario 2: `SET NOT NULL` (direct vs safe sequence)

Environment: PostgreSQL 16.16 (`postgres:16` Docker container on a laptop).
Target column: `coupon_code text DEFAULT 'SAVE10'`.

Safe sequence timed as one migration:

```sql
ALTER TABLE orders ADD CONSTRAINT orders_coupon_code_nn
  CHECK (coupon_code IS NOT NULL) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_coupon_code_nn;
ALTER TABLE orders ALTER COLUMN coupon_code SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_coupon_code_nn;
```

### 3M rows, orders 665 MB (median of two runs per mode)

| Mode | Duration | Writes completed | Reads completed | Peak in-flight (W / R) | Write p95 | Read p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct `SET NOT NULL` | 0.404 s | 0/32 (both runs) | 0/16 (both runs) | 32.5 / 16 | 393 ms | 382 ms |
| Safe `CHECK` + `VALIDATE` sequence | 0.297 s | 23/23 and 24/24 | 11/11 and 12/12 | 1 / 1 | 5.90 ms | 3.61 ms |

- Direct `SET NOT NULL` held `AccessExclusiveLock` while scanning the table.
  Lock samples recorded `AccessExclusiveLock:granted,AccessShareLock:waiting,RowExclusiveLock:waiting`.
  Reads froze alongside writes: 0/16 reads and 0/32 writes completed during
  the migration, and read p95 jumped to 382 ms vs 6.7 ms baseline.
- The safe sequence used `ShareUpdateExclusiveLock` during `VALIDATE
  CONSTRAINT`. Lock samples recorded no waiting locks, and all scheduled
  reads and writes completed during the migration (write p95 5.90 ms, read
  p95 3.61 ms).

## Caveats and trade-offs

- **Hardware and storage:** absolute numbers vary by hardware, CPU count,
  and storage speed. The `index` run used tmpfs storage on a 4 CPU VM; the
  `not-null` run used Docker on a laptop.
- **`not-null` baseline writes:** in the Docker `not-null` run, baseline
  write p95 was elevated in both modes (792 ms direct, 825 ms safe) while
  baseline reads were normal (6.7 ms direct, 6.4 ms safe).
- **`CONCURRENTLY` trade-offs:** `CREATE INDEX CONCURRENTLY` cannot run
  inside a transaction block, waits on older transactions that could modify
  the table, can leave an invalid index behind if it fails, and takes
  longer than plain `CREATE INDEX` (4.47 s vs 3.60 s at 3M rows).
- **Synthetic workload:** writes are single-row inserts and reads are
  primary-key lookups against synthetic rows with a 128-character note.
  Multi-table checkout transactions queue behind the same locks, with
  different baseline latency.
- **Safety:** `validate.py` drops and recreates `orders`. It refuses
  non-local DSNs unless `--allow-remote-dsn` is passed.

## Files

- `validate.py`: seed, traffic generator, migration runner, lock sampler, summary.
- `compose.yaml`: local PostgreSQL 16 Docker setup.
- `make_chart.py`: chart generator for the 3M-row `CREATE INDEX` trace.
- `results/validation-1m.json`, `results/validation-3m.json`, `results/validation-not-null-3m.json`: raw traces and summaries.
- `results/migration-freeze-3m.png`: `CREATE INDEX` chart.
- `web/`: interactive replay UI reading extracted traces from `web/public/`.
