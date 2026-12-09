import json
from datetime import timedelta
from decimal import Decimal as D

import pytest
from conftest import NOW, PROOF

from fleet.api.routes import ROUTES, execute, match
from fleet.core import rules
from fleet.core.errors import ValidationFailed
from fleet.core.seed import build
from fleet.core.services import Context
from fleet.core.store import MemoryStore


def test_merged_hours_unions_and_clips():
    at = lambda h: NOW + timedelta(hours=h)  # noqa: E731
    assert rules.merged_hours([(at(0), at(4)), (at(2), at(6)), (at(8), at(20))], at(1), at(10)) == D("7.0")


def test_ratio_without_data_is_none():
    assert rules.ratio(0, 0) is None and rules.ratio(1, 3) == D("33.3")


def test_utilization_trip_and_delivery_metrics(world):
    _, _, trip, delivery = world.on_road(start=0)
    world.now += timedelta(hours=3)
    world.call("dispatcher", "POST", f"deliveries/{delivery['id']}/outcome", {"outcome": "delivered", "proof": PROOF})
    world.act(trip, "complete", {"end_odometer_km": D("1100")})
    world.now = NOW.replace(hour=0) + timedelta(days=1)
    today = {"date_from": str(NOW.date()), "date_to": str(NOW.date())}
    usage = world.call("fleet_manager", "GET", "analytics/fleet-utilization", query=today)
    assert usage["fleet_utilization_pct"] == "12.5"
    trips = world.call("fleet_manager", "GET", "analytics/trips", query=today)
    assert (trips["completion_rate_pct"], trips["delay_rate_pct"]) == ("100.0", "0.0")
    drops = world.call("fleet_manager", "GET", "analytics/deliveries", query=today)
    assert drops["on_time_in_full_pct"] == "100.0" and drops["unit_fill_rate_pct"] == "100.0"


def test_invalid_period(world):
    with pytest.raises(ValidationFailed):
        world.call(
            "fleet_manager", "GET", "analytics/trips", query={"date_from": "2026-02-02", "date_to": "2026-01-01"}
        )


@pytest.fixture(scope="module")
def seeded():
    store = MemoryStore()
    users = build(store, NOW, "Seed-pass-2026")
    return store, users


def test_seed_covers_every_area(seeded):
    store, _ = seeded
    assert all(store.tables[name] for name in store.tables if name != "refresh_tokens")
    assert {t["status"] for t in store.select("trips")} >= {
        "completed",
        "scheduled",
        "in_transit",
        "delayed",
        "draft",
    }
    assert {d["status"] for d in store.select("deliveries")} >= {"delivered", "partial", "failed", "pending"}
    assert {a["kind"] for a in store.select("alerts")} == {
        "license_expiring",
        "license_expired",
        "maintenance_overdue",
        "trip_delayed",
    }
    assert all(u["email"].endswith("@example.test") for u in store.select("users"))


def test_every_parameterless_get_runs_on_seed_and_is_json(seeded):
    store, users = seeded
    for route in (r for r in ROUTES if r.method == "GET"):
        who = "driver1" if route.path == "auth/me/driver" else "admin"
        ctx = Context(store=store, now=NOW, actor=users[who])
        concrete = route.path.replace("<int:pk>", "1")
        found, params = match("GET", concrete)
        status, body = execute(found, ctx, params)
        assert status == 200
        json.dumps(body)


def test_seed_analytics_are_plausible(seeded):
    store, users = seeded
    ctx = Context(store=store, now=NOW, actor=users["analyst"])
    report = execute(match("GET", "analytics/fuel")[0], ctx)[1]
    assert D(report["total_cost"]) > 0 and report["vehicles"]
    availability = execute(match("GET", "analytics/availability")[0], ctx)[1]
    assert D("0") < D(availability["fleet_availability_pct"]) < D("100")
