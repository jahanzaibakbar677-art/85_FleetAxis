"""Turns service results into JSON-safe values. Decimals are strings, timestamps are ISO 8601 UTC."""

from datetime import UTC, date, datetime
from decimal import Decimal

PRIVATE_FIELDS = frozenset({"password_hash", "failed_logins", "locked_until", "token_version"})


def present(value):
    if isinstance(value, dict):
        return {k: present(v) for k, v in value.items() if k not in PRIVATE_FIELDS}
    if isinstance(value, list | tuple):
        return [present(v) for v in value]
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    return value
