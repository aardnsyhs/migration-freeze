# Migration Freeze

[![CI](https://github.com/aardnsyhs/migration-freeze/actions/workflows/ci.yml/badge.svg)](https://github.com/aardnsyhs/migration-freeze/actions/workflows/ci.yml)

A busy shop updates its database. Shoppers keep checking out. What happens
to their orders while the update runs?

This project measures that. It sends checkout traffic at a 3M-row `orders`
table (80 new orders a second, 40 people viewing orders a second), runs a
schema change in the middle, and records every request. Then it replays the
recording in the browser, side by side: the usual way of writing the change
against the careful way.

Two changes get tested:

1. Adding an index: `CREATE INDEX` against `CREATE INDEX CONCURRENTLY`.
2. Making a column required: direct `SET NOT NULL` against a check
   constraint that gets validated first.

The short version: the usual way locks the door. Orders pile up behind it.
The careful way keeps the door open and takes a little longer, or in the
second test, finishes sooner anyway.

## What the numbers say

Median of two runs per mode, run in ABBA order (usual, careful, careful,
usual) so cache warm-up does not favor either side.

| Change | Setup | How | Took | Finished during the change | Most stuck at once | Slowest typical checkout wait (write p95) | Slowest typical view wait (read p95) |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| `CREATE INDEX` | 3M rows (642 MB), PostgreSQL 16.2, local VM | plain `CREATE INDEX` | 3.60 s | 0 of ~288 orders | 289 orders | 3,438 ms | 26 ms |
| `CREATE INDEX` | 3M rows (642 MB), PostgreSQL 16.2, local VM | `CREATE INDEX CONCURRENTLY` | 4.47 s | 352/352 and 362/362 orders | 3 orders | 19 ms | 25 ms |
| `SET NOT NULL` | 3M rows (665 MB), PostgreSQL 16.16, Docker on a laptop | direct `SET NOT NULL` | 0.404 s | 0/16 views, 0/32 orders | 32.5 orders, 16 views | 393 ms | 382 ms |
| `SET NOT NULL` | 3M rows (665 MB), PostgreSQL 16.16, Docker on a laptop | `CHECK ... NOT VALID` + `VALIDATE` + `SET NOT NULL` | 0.297 s | all views and orders | 1 order, 1 view | 5.90 ms | 3.61 ms |

One honest wrinkle. In the `SET NOT NULL` run, checkout waits were already
slow before the change started (baseline write p95 of 792 ms and 825 ms in
the two modes), while viewing was normal at 6.7 ms. So read the viewing
numbers as the clean result there. [REPORT.md](REPORT.md) has the method,
the lock modes, and the rest of the caveats.

![Chart of the 3M-row CREATE INDEX runs](results/migration-freeze-3m.png)

## Watch the replay

Live demo: https://migration-freeze.vercel.app

Or run it locally:

```bash
cd web
npm ci
npm run dev
```

Open the address Vite prints. The header switches between `CREATE INDEX`
and `SET NOT NULL`. You can also link straight to one:
`?scenario=index` or `?scenario=not-null`.

## Run the benchmark yourself

> **Warning:** `validate.py` runs `DROP TABLE IF EXISTS orders` and rebuilds
> the table on every run. Point it at a throwaway local database only. It
> refuses non-local connection strings unless you pass `--allow-remote-dsn`.

With Docker:

```bash
docker compose up -d --wait
python3 -m venv .venv
.venv/bin/pip install asyncpg

# Test 1: CREATE INDEX against CREATE INDEX CONCURRENTLY
.venv/bin/python validate.py --scenario index --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --dsn postgresql://migration_freeze:migration_freeze@127.0.0.1:54329/migration_freeze \
  --out /tmp/index-3m.json

# Test 2: SET NOT NULL, direct against check-then-validate
.venv/bin/python validate.py --scenario not-null --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --dsn postgresql://migration_freeze:migration_freeze@127.0.0.1:54329/migration_freeze \
  --out /tmp/not-null-3m.json

docker compose down -v
```

`DATABASE_URL` works too, if you would rather not pass `--dsn`. Your numbers
will differ from the ones above. Hardware and storage move them around.
The shape of the result is the part worth checking.

## No Docker?

Skip `--dsn` and `DATABASE_URL`, and the script starts its own embedded
PostgreSQL through `pgserver`:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python validate.py --scenario index --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --out /tmp/index-3m.json
python3 make_chart.py
```

Its data directory defaults to `/var/tmp/migration-freeze/pgdata`. Use
`--pgdata` to put it somewhere else.

## License

MIT. See [LICENSE](LICENSE).
