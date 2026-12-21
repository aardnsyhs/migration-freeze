# Migration Freeze

Validation experiment: what happens to checkout writes while PostgreSQL
builds an index on a production-sized `orders` table, with and without
`CONCURRENTLY`.

See `REPORT.md` for method, results, and caveats.

## Reproduce with Docker

```bash
docker compose up -d --wait
python3 -m venv .venv
.venv/bin/pip install asyncpg
.venv/bin/python validate.py --rows 1000000 --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --dsn postgresql://migration_freeze:migration_freeze@127.0.0.1:54329/migration_freeze \
  --out /tmp/docker-1m.json
docker compose down -v
```

`validate.py` also reads `DATABASE_URL` when `--dsn` is omitted. Absolute
numbers vary by hardware and storage.

## Fallback: embedded PostgreSQL

If Docker is unavailable, omit `--dsn` and `DATABASE_URL` to use `pgserver`:

```bash
python3 -m venv .venv
.venv/bin/pip install pgserver asyncpg matplotlib
.venv/bin/python validate.py --rows 3000000 --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --out results/validation-3m.json
python3 make_chart.py
```

The embedded data directory defaults to `/var/tmp/migration-freeze/pgdata`
because `/tmp` in the validation VM is a 512 MB tmpfs. Override with
`--pgdata`.
