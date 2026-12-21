# Migration Freeze

Benchmarks and a browser replay comparing blocking PostgreSQL schema
migrations against their non-blocking alternatives under open-loop checkout
traffic (80 writes/sec, 40 reads/sec) on a 3M-row `orders` table. Both
scenarios show the same pattern: a short lock turns into a visible request
queue, and the safer DDL sequence trades lock scope for extra steps or wall
time.

## Headline results (median of two runs per mode, ABBA)

| Scenario | Environment | Mode | Duration | Completed during migration | Peak in-flight | Write p95 | Read p95 |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| `CREATE INDEX` | 3M rows (642 MB), PG 16.2 local VM | plain `CREATE INDEX` | 3.60 s | 0 of ~288 writes | 289 writes | 3,438 ms | 26 ms |
| `CREATE INDEX` | 3M rows (642 MB), PG 16.2 local VM | `CREATE INDEX CONCURRENTLY` | 4.47 s | 352/352 and 362/362 writes | 3 writes | 19 ms | 25 ms |
| `SET NOT NULL` | 3M rows (665 MB), PG 16.16 Docker on a laptop | direct `SET NOT NULL` | 0.404 s | 0/16 reads, 0/32 writes | 32.5 writes, 16 reads | 393 ms | 382 ms |
| `SET NOT NULL` | 3M rows (665 MB), PG 16.16 Docker on a laptop | `CHECK ... NOT VALID` + `VALIDATE` + `SET NOT NULL` | 0.297 s | all reads and writes | 1 write, 1 read | 5.90 ms | 3.61 ms |

In the `SET NOT NULL` Docker run, baseline read p95 was 6.7 ms before the
direct migration, while baseline write p95 was elevated in both modes
(792 ms direct, 825 ms safe). See [REPORT.md](REPORT.md) for method, lock
modes, trade-offs, and caveats.

![3M-row CREATE INDEX benchmark chart](results/migration-freeze-3m.png)

## Run the web replay

```bash
cd web
npm ci
npm run dev
```

Open the URL Vite prints. Switch between `CREATE INDEX` and `SET NOT NULL`
in the header (or pass `?scenario=index` / `?scenario=not-null`).

## Reproduce with Docker

> **Warning:** `validate.py` executes `DROP TABLE IF EXISTS orders` and
> recreates the table on every run. Run it only against a disposable local
> database. Non-local DSNs are refused unless you pass `--allow-remote-dsn`.

```bash
docker compose up -d --wait
python3 -m venv .venv
.venv/bin/pip install asyncpg

# Scenario 1: CREATE INDEX vs CREATE INDEX CONCURRENTLY
.venv/bin/python validate.py --scenario index --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --dsn postgresql://migration_freeze:migration_freeze@127.0.0.1:54329/migration_freeze \
  --out /tmp/index-3m.json

# Scenario 2: SET NOT NULL (direct vs CHECK + VALIDATE)
.venv/bin/python validate.py --scenario not-null --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --dsn postgresql://migration_freeze:migration_freeze@127.0.0.1:54329/migration_freeze \
  --out /tmp/not-null-3m.json

docker compose down -v
```

`validate.py` also reads `DATABASE_URL` when `--dsn` is omitted. Absolute
numbers vary by hardware and storage.

## Fallback: embedded PostgreSQL

If Docker is unavailable, omit `--dsn` and `DATABASE_URL` to use `pgserver`:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python validate.py --scenario index --rows 3000000 \
  --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --out /tmp/index-3m.json
python3 make_chart.py
```

The embedded data directory defaults to `/var/tmp/migration-freeze/pgdata`.
Override it with `--pgdata`.
