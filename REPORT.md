# Migration Freeze: what was measured

Date: 2026-12-21

Two schema changes, each run two ways, against a 3M-row `orders` table
with shoppers arriving the whole time: 80 new orders a second, 40 people
viewing orders a second.

1. `CREATE INDEX` against `CREATE INDEX CONCURRENTLY`
2. Direct `SET NOT NULL` against `CHECK ... NOT VALID`, then
   `VALIDATE CONSTRAINT`, then `SET NOT NULL`, then `DROP CONSTRAINT`

## How the test runs

The `orders` table holds made-up rows: a customer, a status, a total, a
timestamp, and a 128-character note. The `not-null` test adds one more
column, `coupon_code text DEFAULT 'SAVE10'`, so orders placed mid-test
still have a value in it. Without that default, the final `SET NOT NULL`
would fail on rows written during the test itself.

Traffic starts 3 seconds before the schema change and keeps going for 2
seconds after it ends. New orders are one-row `INSERT`s. Views are
primary-key `SELECT`s. The rate stays fixed no matter how far behind the
database falls, which is what makes the pile-up visible: a slower client
would politely wait and hide the queue.

Reads and writes use separate connection pools, 20 for reads and 50 for
writes. So at most 50 writers ever wait inside PostgreSQL. The rest wait
in the application. Both count as stuck, measured from the moment each
request was scheduled to arrive. That is the wait a shopper feels.

Each test runs four times in ABBA order: usual, careful, careful, usual.
Running the careful way second and third keeps cache warm-up from
flattering one side. Between runs the change is undone, then
`VACUUM ANALYZE` and `CHECKPOINT` run. Lock modes and waiting sessions
get sampled every 100 ms while all this happens.

## Test 1: adding an index

PostgreSQL 16.2, embedded instance, 4 CPU VM, tmpfs storage. The index
covers `(customer_id, status, created_at DESC)`.

### 3M rows. Table 642 MB, index 116 MB. Median of two runs per mode.

| How | Build took | Orders finished during the build | Most orders stuck at once | Checkout wait p95 | View wait p95 |
| --- | ---: | --- | ---: | ---: | ---: |
| `CREATE INDEX` | 3.60 s | 0 of ~288 (0/287 and 0/289) | 289 | 3,438 ms | 26 ms |
| `CREATE INDEX CONCURRENTLY` | 4.47 s | 352/352 and 362/362 | 3 | 19 ms | 25 ms |

Before each build, checkout wait p95 sat around 2 ms. Nothing errored in
any run.

Plain `CREATE INDEX` held `ShareLock`. Writers queued behind it on
`RowExclusiveLock`, 50 sessions deep, which is the write pool limit.
Viewing orders kept working the whole time, because `ShareLock` does not
conflict with the `AccessShareLock` a `SELECT` takes. That split is the
whole story of this test: new orders stop, viewing does not.

`CREATE INDEX CONCURRENTLY` held `ShareUpdateExclusiveLock` and nobody
waited on a lock at all. It took about a second longer. Checkout wait p95
stayed at 19 ms.

### 1M rows, for reference. Table 214 MB, index 39 MB.

| How | Build took | Orders finished during the build | Most orders stuck at once | Checkout wait p95 | View wait p95 |
| --- | ---: | --- | ---: | ---: | ---: |
| `CREATE INDEX` | 1.07 s | 0 of 81 to 90 | 86.5 | 1,030 ms | 42 ms |
| `CREATE INDEX CONCURRENTLY` | 1.23 s | 94/95 and 101/101 | 2.5 | 14 ms | 15 ms |

Same shape, smaller pile. The freeze lasts as long as the build does, so
table size is what turns this from a hiccup into an outage.

## Test 2: making a column required

PostgreSQL 16.16, `postgres:16` in Docker on a laptop. The column is
`coupon_code text DEFAULT 'SAVE10'`.

The careful sequence, timed as one change:

```sql
ALTER TABLE orders ADD CONSTRAINT orders_coupon_code_nn
  CHECK (coupon_code IS NOT NULL) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_coupon_code_nn;
ALTER TABLE orders ALTER COLUMN coupon_code SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_coupon_code_nn;
```

### 3M rows. Table 665 MB. Median of two runs per mode.

| How | Took | Orders finished | Views finished | Most stuck at once (orders / views) | Checkout wait p95 | View wait p95 |
| --- | ---: | --- | --- | ---: | ---: | ---: |
| Direct `SET NOT NULL` | 0.404 s | 0/32 (both runs) | 0/16 (both runs) | 32.5 / 16 | 393 ms | 382 ms |
| Check, validate, then set | 0.297 s | 23/23 and 24/24 | 11/11 and 12/12 | 1 / 1 | 5.90 ms | 3.61 ms |

Direct `SET NOT NULL` takes `AccessExclusiveLock` and scans the table
while holding it. The lock samples show exactly that:
`AccessExclusiveLock:granted,AccessShareLock:waiting,RowExclusiveLock:waiting`.
Everything waits. Zero of 16 views and zero of 32 orders finished during
the change, and view wait p95 jumped from a 6.7 ms baseline to 382 ms.
Even looking at orders stops.

The careful sequence spends its scan time in `VALIDATE CONSTRAINT`,
which holds only `ShareUpdateExclusiveLock`. No session waited on a lock.
Every scheduled order and view finished during the change. And it
finished first overall, 0.297 s against 0.404 s, because the final
`SET NOT NULL` can skip its own scan once the validated check constraint
proves there are no NULLs. One scan instead of one scan under a heavier
lock, on this machine at least.

## Caveats, stated plainly

Your hardware will give you different numbers. CPU count and storage
speed move every duration in this report. The index test ran on tmpfs in
a 4 CPU VM. The not-null test ran in Docker on a laptop. Treat the
absolute times as local, and the contrast between the two ways as the
finding.

The not-null baseline was dirty. Checkout wait p95 was already high
before the change in both modes, 792 ms direct and 825 ms careful, while
viewing sat at a normal 6.7 ms and 6.4 ms. Something else was loading
that database. So do not compare checkout waits against baseline in
test 2. The viewing freeze stands on its own: normal baseline, zero
finished, lock samples showing views waiting.

`CREATE INDEX CONCURRENTLY` has real costs. It cannot run inside a
transaction block. It waits for older transactions that could still
modify the table. If the build fails, it can leave an invalid index
behind for you to drop or rebuild. And it takes longer: 4.47 s against
3.60 s at 3M rows here. You pay about a second to keep checkout open.
Most days that trade is worth it. It is still a trade.

The workload is synthetic. One-row inserts, primary-key lookups, a
128-character note padding each row. A real checkout touches several
tables in one transaction. It queues behind the same locks, but its
baseline latency will not look like 2 ms.

Last, safety. `validate.py` drops and rebuilds `orders`. It refuses
non-local connection strings unless you pass `--allow-remote-dsn`. Keep
it that way.

## Files

- `validate.py`: seeds the table, generates traffic, runs the change,
  samples locks, writes the summary.
- `compose.yaml`: local PostgreSQL 16 in Docker.
- `make_chart.py`: draws the 3M-row `CREATE INDEX` chart.
- `results/validation-1m.json`, `results/validation-3m.json`,
  `results/validation-not-null-3m.json`: raw traces and summaries.
- `results/migration-freeze-3m.png`: the chart.
- `web/`: the browser replay, reading extracted traces from
  `web/public/`.
