"""Persistence boundary used by all services.

Records are plain dicts. Filters use a subset of Django lookup syntax
(field, field__in, __lt, __lte, __gt, __gte, __isnull) so the Django adapter is trivial.
MemoryStore backs the framework-independent tests and the seed export.
"""

import copy
from contextlib import contextmanager

TABLES = (
    "users",
    "refresh_tokens",
    "vehicles",
    "vehicle_status_history",
    "drivers",
    "trips",
    "trip_events",
    "deliveries",
    "delivery_proofs",
    "delivery_events",
    "maintenance_schedules",
    "work_orders",
    "defects",
    "fuel_records",
    "trip_expenses",
    "incidents",
    "incident_actions",
    "alerts",
)


def _matches(row, filters):
    for key, expected in filters.items():
        field, _, op = key.partition("__")
        value = row.get(field)
        if op == "":
            ok = value == expected
        elif op == "in":
            ok = value in expected
        elif op == "isnull":
            ok = (value is None) == expected
        elif value is None:
            ok = False
        elif op == "lt":
            ok = value < expected
        elif op == "lte":
            ok = value <= expected
        elif op == "gt":
            ok = value > expected
        elif op == "gte":
            ok = value >= expected
        else:
            raise ValueError(f"Unsupported lookup: {key}")
        if not ok:
            return False
    return True


class MemoryStore:
    def __init__(self):
        self.tables = {name: {} for name in TABLES}
        self.sequences = {name: 0 for name in TABLES}
        self._depth = 0

    @contextmanager
    def atomic(self):
        """All-or-nothing block. Nested blocks roll back with their own snapshot."""
        snapshot = (copy.deepcopy(self.tables), dict(self.sequences))
        self._depth += 1
        try:
            yield
        except Exception:
            self.tables, self.sequences = snapshot
            raise
        finally:
            self._depth -= 1

    def insert(self, table, values):
        self.sequences[table] += 1
        row = {"id": self.sequences[table], **values}
        self.tables[table][row["id"]] = row
        return dict(row)

    def get(self, table, pk, for_update=False):
        row = self.tables[table].get(pk)
        return dict(row) if row else None

    def update(self, table, pk, values):
        self.tables[table][pk].update(values)
        return dict(self.tables[table][pk])

    def delete(self, table, pk):
        del self.tables[table][pk]

    def select(self, table, **filters):
        return [dict(r) for r in self.tables[table].values() if _matches(r, filters)]

    def query(self, table, filters, search=None, search_fields=(), order="-id", offset=0, limit=20):
        rows = self.select(table, **filters)
        if search:
            term = search.lower()
            rows = [r for r in rows if any(term in str(r.get(f) or "").lower() for f in search_fields)]
        field = order.lstrip("-")
        rows.sort(key=lambda r: (r.get(field) is not None, r.get(field) or 0, r["id"]), reverse=order.startswith("-"))
        return len(rows), rows[offset : offset + limit]
