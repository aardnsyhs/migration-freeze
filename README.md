# Migration Freeze

Validation experiment: what happens to checkout writes while PostgreSQL
builds an index on a production-sized `orders` table, with and without
`CONCURRENTLY`.

See `REPORT.md` for method, results, and caveats.

## Reproduce

```bash
python3 -m venv .venv
.venv/bin/pip install pgserver asyncpg matplotlib
.venv/bin/python validate.py --rows 3000000 --write-rate 80 --read-rate 40 \
  --sequence normal,concurrent,concurrent,normal \
  --out results/validation-3m.json
python3 make_chart.py
```

Notes:

- The embedded PostgreSQL data directory defaults to
  `/var/tmp/migration-freeze/pgdata` because `/tmp` in the validation VM is
  a 512 MB tmpfs. Override with `--pgdata`.
- On a normal machine, Docker PostgreSQL is the intended reproduction
  path for the public version; the embedded server is a validation
  shortcut.
