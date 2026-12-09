"""Application services. Each public function takes a context and enforces its business rules."""

from dataclasses import dataclass
from datetime import datetime

from ..errors import Conflict, NotFound
from ..security import Tokens
from ..store import MemoryStore


@dataclass
class Context:
    store: object
    now: datetime
    actor: dict | None = None
    tokens: Tokens | None = None

    @property
    def today(self):
        return self.now.date()


def must_get(ctx, table, pk, label, for_update=False):
    row = ctx.store.get(table, pk, for_update=for_update)
    if row is None:
        raise NotFound(f"{label} {pk} was not found.")
    return row


def ensure_unique(ctx, table, field, value, label, exclude_id=None):
    if any(r["id"] != exclude_id for r in ctx.store.select(table, **{field: value})):
        raise Conflict(f"{label} '{value}' already exists.", {field: ["Already in use."]}, code="duplicate")


def own_driver(ctx):
    """The driver profile of a driver-role actor, or None for other roles."""
    if ctx.actor["role"] != "driver":
        return None
    rows = ctx.store.select("drivers", user_id=ctx.actor["id"])
    return rows[0] if rows else {"id": -1}


__all__ = ["Context", "MemoryStore", "must_get", "ensure_unique", "own_driver"]
