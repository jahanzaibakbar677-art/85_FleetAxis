"""Writes the synthetic seed as SQL INSERTs (an alternative to `manage.py seed_demo`).

Usage: SEED_PASSWORD=... python tools/export_seed_sql.py > seed.sql    (run from backend/, after the schema)
"""

import os
import sys
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fleet.core.seed import build  # noqa: E402
from fleet.core.store import TABLES, MemoryStore  # noqa: E402


def literal(value):
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int | Decimal):
        return str(value)
    if isinstance(value, date | datetime):
        value = value.isoformat()
    return "'" + str(value).replace("'", "''") + "'"


def to_sql(store):
    lines = ["BEGIN;"]
    for table in TABLES:
        rows = list(store.tables[table].values())
        for row in rows:
            lines.append(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join(map(literal, row.values()))});")
        if rows:
            lines.append(f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), {store.sequences[table]});")
    return "\n".join([*lines, "COMMIT;", ""])


if __name__ == "__main__":
    password = os.environ.get("SEED_PASSWORD")
    if not password:
        sys.exit("Set SEED_PASSWORD (10+ characters, letters and digits).")
    memory = MemoryStore()
    build(memory, datetime.now(UTC), password)
    sys.stdout.write(to_sql(memory))
