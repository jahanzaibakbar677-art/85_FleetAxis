"""Shared pagination, filtering, search and ordering for list endpoints."""

from datetime import UTC, date, datetime, time, timedelta

from ..core.errors import ValidationFailed

PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


def _bool(raw):
    if raw.lower() in ("true", "1"):
        return True
    if raw.lower() in ("false", "0"):
        return False
    raise ValueError(raw)


def _day_start(raw):
    return datetime.combine(date.fromisoformat(raw), time.min, UTC)


def _day_end(raw):
    return _day_start(raw) + timedelta(days=1)


PARSERS = {
    "str": str,
    "int": int,
    "bool": _bool,
    "date": date.fromisoformat,
    "day_start": _day_start,
    "day_end": _day_end,
}


def parse_params(query, spec):
    """spec maps a query parameter to (lookup, type). Unknown parameters are rejected."""
    out, errors = {}, {}
    for name, raw in query.items():
        if name not in spec:
            errors[name] = ["Unknown query parameter."]
            continue
        lookup, kind = spec[name]
        try:
            out[lookup] = PARSERS[kind](raw)
        except ValueError:
            errors[name] = [f"Expected {kind}."]
    if errors:
        raise ValidationFailed("Invalid query parameters.", errors)
    return out


def listing(table, *, filters=None, search=(), ordering=(), default_order="-id", scope=None, view=None):
    spec = {name: value for name, value in (filters or {}).items()}
    spec.update({"page": ("page", "int"), "page_size": ("page_size", "int"), "ordering": ("ordering", "str")})
    if search:
        spec["search"] = ("search", "str")

    def handler(ctx, params, data, query):
        parsed = parse_params(query, spec)
        page = parsed.pop("page", 1)
        size = parsed.pop("page_size", PAGE_SIZE)
        order = parsed.pop("ordering", default_order)
        term = parsed.pop("search", None)
        if page < 1 or not 1 <= size <= MAX_PAGE_SIZE:
            raise ValidationFailed(f"page must be >= 1 and page_size 1-{MAX_PAGE_SIZE}.")
        if order != default_order and order.lstrip("-") not in ("id", *ordering):
            raise ValidationFailed("Unsupported ordering.", {"ordering": [f"Use one of id, {', '.join(ordering)}."]})
        if scope:
            parsed.update(scope(ctx, params))
        count, rows = ctx.store.query(
            table, parsed, search=term, search_fields=search, order=order, offset=(page - 1) * size, limit=size
        )
        if view:
            rows = [view(ctx, r) for r in rows]
        return {"count": count, "page": page, "page_size": size, "results": rows}

    handler.query_spec = spec
    return handler
