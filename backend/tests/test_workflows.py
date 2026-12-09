from datetime import timedelta
from decimal import Decimal as D

import pytest
from conftest import PROOF

from fleet.core.errors import Conflict, Forbidden, NotFound, RuleViolation, ValidationFailed


def codes(error):
    return {b["code"] for b in error.value.details["blockers"]}


def schedule_fails(world, trip):
    with pytest.raises(RuleViolation) as error:
        world.act(trip, "schedule")
    return codes(error)


# --- fleet and drivers ---------------------------------------------------------


def test_registration_number_is_normalised_and_unique(world):
    assert world.vehicle("ab 12 cd")["registration_number"] == "AB12CD"
    with pytest.raises(Conflict):
        world.vehicle("AB12CD")


def test_odometer_cannot_decrease(world):
    vehicle = world.vehicle()
    with pytest.raises(RuleViolation):
        world.call("fleet_manager", "PATCH", f"vehicles/{vehicle['id']}", {"odometer_km": D("5")})


def test_status_changes_are_validated_and_recorded(world):
    vehicle = world.vehicle()
    path = f"vehicles/{vehicle['id']}"
    world.call("fleet_manager", "POST", f"{path}/status", {"status": "retired", "reason": "Sold"})
    with pytest.raises(RuleViolation):
        world.call("fleet_manager", "POST", f"{path}/status", {"status": "available", "reason": "x"})
    history = world.call("fleet_manager", "GET", f"{path}/history")
    assert [h["to_status"] for h in history] == ["available", "retired"]


def test_driver_availability_is_derived(world):
    assert world.driver("E1")["id"] and world.driver("E2", expiry_days=-1)
    rows = world.call("dispatcher", "GET", "drivers", query={"ordering": "id"})["results"]
    assert [(r["availability"], r["license_state"]) for r in rows] == [
        ("available", "valid"),
        ("unavailable", "expired"),
    ]


# --- eligibility ---------------------------------------------------------------


@pytest.mark.parametrize("days,blocked", [(-1, True), (0, False), (30, False)])
def test_licence_expiry_boundary(world, days, blocked):
    trip = world.trip(world.vehicle(), world.driver(expiry_days=days))
    if blocked:
        assert "license_expired" in schedule_fails(world, trip)
    else:
        assert world.act(trip, "schedule")["status"] == "scheduled"


def test_unavailable_driver_and_wrong_class(world):
    driver = world.driver(cls="B")
    world.call("fleet_manager", "PATCH", f"drivers/{driver['id']}", {"employment_status": "suspended"})
    assert schedule_fails(world, world.trip(world.vehicle(), driver)) == {"driver_unavailable", "license_class"}


def test_capacity_checked_when_adding_delivery_and_changing_vehicle(world):
    driver = world.driver()
    trip = world.trip(world.vehicle(capacity="500"), driver)
    world.delivery(trip, weight="500")
    with pytest.raises(RuleViolation) as error:
        world.delivery(trip, "D-2", weight="0.01")
    assert error.value.code == "over_capacity"
    small = world.vehicle("TT-009", capacity="100")
    world.call("dispatcher", "PATCH", f"trips/{trip['id']}", {"vehicle_id": small["id"]})
    assert "over_capacity" in schedule_fails(world, trip)


def test_overlapping_reservations_blocked_but_back_to_back_allowed(world):
    vehicle, driver = world.vehicle(), world.driver()
    world.act(world.trip(vehicle, driver, "T-1", start=1, hours=5), "schedule")
    assert schedule_fails(world, world.trip(vehicle, driver, "T-2", start=3)) == {
        "vehicle_conflict",
        "driver_conflict",
    }
    assert world.act(world.trip(vehicle, driver, "T-3", start=6), "schedule")["status"] == "scheduled"


def test_cannot_dispatch_while_resource_is_active(world):
    vehicle, driver, _, _ = world.on_road()
    later = world.trip(vehicle, driver, "T-2", start=8)
    world.act(later, "schedule")
    with pytest.raises(RuleViolation) as error:
        world.act(later, "dispatch")
    assert {"vehicle_conflict", "driver_conflict", "vehicle_unavailable"} <= codes(error)


def test_dispatch_window(world):
    far = world.trip(world.vehicle(), world.driver(), start=48)
    world.act(far, "schedule")
    with pytest.raises(RuleViolation) as error:
        world.act(far, "dispatch")
    assert codes(error) == {"too_early"}


def test_failed_dispatch_changes_nothing(world):
    vehicle, driver = world.vehicle(), world.driver()
    trip = world.trip(vehicle, driver)
    world.act(trip, "schedule")
    world.call("fleet_manager", "PATCH", f"drivers/{driver['id']}", {"employment_status": "on_leave"})
    with pytest.raises(RuleViolation):
        world.act(trip, "dispatch")
    assert world.store.get("vehicles", vehicle["id"])["status"] == "available"
    assert world.store.get("trips", trip["id"])["status"] == "scheduled"


def test_readiness_and_assignment_options(world):
    vehicle, driver = world.vehicle(), world.driver(expiry_days=-5)
    trip = world.trip(vehicle, driver)
    ready = world.call("dispatcher", "GET", f"trips/{trip['id']}/readiness")
    assert not ready["ready"] and ready["blockers"][0]["code"] == "license_expired"
    options = world.call("dispatcher", "GET", f"trips/{trip['id']}/assignment-options")
    assert options["vehicles"][0]["eligible"] and not options["drivers"][0]["eligible"]


# --- trip lifecycle and deliveries ----------------------------------------------


def test_full_lifecycle(world):
    vehicle, driver, trip, delivery = world.on_road()
    assert world.store.get("vehicles", vehicle["id"])["status"] == "on_trip"
    with pytest.raises(RuleViolation) as error:
        world.act(trip, "complete", {"end_odometer_km": D("1100")}, "driver")
    assert error.value.code == "deliveries_pending"
    world.call("driver", "POST", f"deliveries/{delivery['id']}/outcome", {"outcome": "delivered", "proof": PROOF})
    done = world.act(trip, "complete", {"end_odometer_km": D("1100")}, "driver")
    assert done["status"] == "completed" and done["was_delayed"] is False
    assert world.store.get("vehicles", vehicle["id"])["odometer_km"] == D("1100")
    assert world.store.get("vehicles", vehicle["id"])["status"] == "available"
    detail = world.call("dispatcher", "GET", f"trips/{trip['id']}")
    assert [h["to_status"] for h in detail["history"]] == [
        "draft",
        "scheduled",
        "dispatched",
        "in_transit",
        "completed",
    ]
    proof = world.call("dispatcher", "GET", f"deliveries/{delivery['id']}")["proof"]
    assert proof["received_by"] == "Clerk"


@pytest.mark.parametrize("action", ["dispatch", "start", "resume"])
def test_invalid_transitions_from_draft(world, action):
    trip = world.trip(world.vehicle(), world.driver())
    with pytest.raises(RuleViolation) as error:
        world.act(trip, action)
    assert error.value.code == "invalid_transition"


def test_delay_resume_marks_trip_late(world):
    _, _, trip, delivery = world.on_road()
    world.act(trip, "delay", {"note": "Traffic", "revised_eta": world.now + timedelta(hours=9)})
    world.act(trip, "resume")
    world.call("dispatcher", "POST", f"deliveries/{delivery['id']}/outcome", {"outcome": "delivered", "proof": PROOF})
    assert world.act(trip, "complete", {"end_odometer_km": D("1100")})["was_delayed"] is True


def test_cancel_releases_vehicle_and_cancels_pending_deliveries(world):
    vehicle, _, trip, delivery = world.on_road()
    world.act(trip, "cancel", {"reason": "Customer cancelled"})
    assert world.store.get("vehicles", vehicle["id"])["status"] == "available"
    assert world.store.get("deliveries", delivery["id"])["status"] == "cancelled"


@pytest.mark.parametrize(
    "payload",
    [
        {"outcome": "delivered"},
        {"outcome": "delivered", "delivered_quantity": 3, "proof": PROOF},
        {"outcome": "partial", "delivered_quantity": 10, "reason": "r", "proof": PROOF},
        {"outcome": "partial", "delivered_quantity": 3, "proof": PROOF},
        {"outcome": "failed"},
    ],
)
def test_invalid_outcomes(world, payload):
    *_, delivery = world.on_road()
    with pytest.raises(ValidationFailed):
        world.call("dispatcher", "POST", f"deliveries/{delivery['id']}/outcome", payload)
    assert world.store.select("delivery_proofs") == []


def test_outcome_requires_departure_and_is_single(world):
    trip = world.trip(world.vehicle(), world.driver())
    delivery = world.delivery(trip)
    path = f"deliveries/{delivery['id']}/outcome"
    with pytest.raises(RuleViolation):
        world.call("dispatcher", "POST", path, {"outcome": "failed", "reason": "r"})
    for action in ("schedule", "dispatch", "start"):
        world.act(trip, action)
    world.call("dispatcher", "POST", path, {"outcome": "failed", "reason": "Closed"})
    with pytest.raises(Conflict):
        world.call("dispatcher", "POST", path, {"outcome": "failed", "reason": "Closed"})


def test_partial_then_redelivery_carries_balance_once(world):
    *_, delivery = world.on_road()
    world.call(
        "dispatcher",
        "POST",
        f"deliveries/{delivery['id']}/outcome",
        {"outcome": "partial", "delivered_quantity": 4, "reason": "Damaged", "proof": PROOF},
    )
    follow = world.trip(world.vehicle("TT-002"), world.driver("E2"), "T-2")
    path = f"deliveries/{delivery['id']}/redeliver"
    copy = world.call("dispatcher", "POST", path, {"trip_id": follow["id"], "reference": "D-1R"})
    assert (copy["quantity"], copy["weight_kg"], copy["redelivery_of_id"]) == (6, "60.00", delivery["id"])
    with pytest.raises(Conflict):
        world.call("dispatcher", "POST", path, {"trip_id": follow["id"], "reference": "D-1S"})


# --- maintenance ----------------------------------------------------------------


def test_overdue_maintenance_blocks_dispatch_until_completed(world):
    vehicle = world.vehicle()
    plan = world.call(
        "maintenance_manager",
        "POST",
        "maintenance/schedules",
        {
            "vehicle_id": vehicle["id"],
            "name": "Service",
            "interval_days": 30,
            "next_due_date": world.now.date() - timedelta(days=1),
        },
    )
    trip = world.trip(vehicle, world.driver())
    world.act(trip, "schedule")
    with pytest.raises(RuleViolation) as error:
        world.act(trip, "dispatch")
    assert codes(error) == {"maintenance_overdue"}
    order = world.call(
        "maintenance_manager",
        "POST",
        "maintenance/work-orders",
        {
            "vehicle_id": vehicle["id"],
            "schedule_id": plan["id"],
            "kind": "service",
            "description": "d",
            "scheduled_for": world.now.date(),
        },
    )
    base = f"maintenance/work-orders/{order['id']}"
    world.call("maintenance_manager", "POST", f"{base}/start")
    assert world.store.get("vehicles", vehicle["id"])["status"] == "in_maintenance"
    world.call("maintenance_manager", "POST", f"{base}/complete", {"cost": D("10"), "service_notes": "ok"})
    assert world.act(trip, "dispatch")["status"] == "dispatched"
    row = world.call("maintenance_manager", "GET", "maintenance/schedules")["results"][0]
    assert row["is_overdue"] is False and row["next_due_date"] == "2027-01-03"


def test_overdue_by_distance(world):
    vehicle = world.vehicle()
    world.call(
        "maintenance_manager",
        "POST",
        "maintenance/schedules",
        {"vehicle_id": vehicle["id"], "name": "Km", "interval_km": 100, "next_due_km": D("1000")},
    )
    assert world.call("maintenance_manager", "GET", "maintenance/schedules")["results"][0]["is_overdue"]


def test_critical_defect_blocks_dispatch_and_repair_clears_it(world):
    vehicle, trip_driver = world.vehicle(), world.driver()
    defect = world.call(
        "fleet_manager",
        "POST",
        "defects",
        {"vehicle_id": vehicle["id"], "severity": "critical", "description": "Brakes"},
    )
    trip = world.trip(vehicle, trip_driver)
    world.act(trip, "schedule")
    with pytest.raises(RuleViolation) as error:
        world.act(trip, "dispatch")
    assert codes(error) == {"blocking_defect"}
    order = world.call(
        "maintenance_manager",
        "POST",
        "maintenance/work-orders",
        {
            "vehicle_id": vehicle["id"],
            "kind": "repair",
            "description": "d",
            "scheduled_for": world.now.date(),
            "defect_ids": [defect["id"]],
        },
    )
    base = f"maintenance/work-orders/{order['id']}"
    world.call("maintenance_manager", "POST", f"{base}/start")
    world.call("maintenance_manager", "POST", f"{base}/complete", {"cost": D("99"), "service_notes": "fixed"})
    assert world.act(trip, "dispatch")["status"] == "dispatched"


def test_work_cannot_start_on_vehicle_on_trip(world):
    vehicle, *_ = world.on_road()
    order = world.call(
        "maintenance_manager",
        "POST",
        "maintenance/work-orders",
        {"vehicle_id": vehicle["id"], "kind": "repair", "description": "d", "scheduled_for": world.now.date()},
    )
    with pytest.raises(Conflict):
        world.call("maintenance_manager", "POST", f"maintenance/work-orders/{order['id']}/start")


def test_driver_defect_only_for_own_vehicle(world):
    vehicle, *_ = world.on_road()
    other = world.vehicle("TT-002")
    body = {"severity": "low", "description": "d"}
    assert world.call("driver", "POST", "defects", {**body, "vehicle_id": vehicle["id"]})
    with pytest.raises(Forbidden):
        world.call("driver", "POST", "defects", {**body, "vehicle_id": other["id"]})


# --- fuel, expenses, incidents, alerts ------------------------------------------


def fuel(world, vehicle, odometer, litres, receipt, full=True, trip=None, role="fleet_manager"):
    return world.call(
        role,
        "POST",
        "fuel",
        {
            "vehicle_id": vehicle["id"],
            "trip_id": trip,
            "filled_at": world.now,
            "litres": D(litres),
            "total_cost": D(litres) * 2,
            "odometer_km": D(odometer),
            "is_full_tank": full,
            "station": "S",
            "receipt_reference": receipt,
        },
    )


def test_full_to_full_efficiency(world):
    vehicle = world.vehicle()
    for odometer, litres, receipt, full in (
        ("1000", "50", "a", True),
        ("1200", "20", "b", False),
        ("1500", "40", "c", True),
        ("1600", "15", "d", False),
    ):
        fuel(world, vehicle, odometer, litres, receipt, full)
        world.now += timedelta(minutes=1)
    result = world.call("fleet_manager", "GET", f"vehicles/{vehicle['id']}/fuel-efficiency")
    assert (result["measured_distance_km"], result["measured_litres"]) == ("500", "60")
    assert (result["litres_per_100km"], result["km_per_litre"], result["fuel_cost_per_km"]) == (
        "12.00",
        "8.33",
        "0.240",
    )


def test_efficiency_without_two_full_fills_is_unknown(world):
    vehicle = world.vehicle()
    fuel(world, vehicle, "1000", "50", "a")
    assert world.call("fleet_manager", "GET", f"vehicles/{vehicle['id']}/fuel-efficiency")["km_per_litre"] is None


def test_fuel_duplicates_and_odometer_regression(world):
    vehicle = world.vehicle()
    fuel(world, vehicle, "1500", "10", "a")
    with pytest.raises(Conflict):
        fuel(world, vehicle, "1600", "10", "a")
    world.now += timedelta(hours=1)
    with pytest.raises(RuleViolation):
        fuel(world, vehicle, "1400", "10", "b")


def test_trip_costs(world):
    vehicle, _, trip, delivery = world.on_road()
    fuel(world, vehicle, "1050", "20", "a", trip=trip["id"], role="driver")
    world.call(
        "driver",
        "POST",
        "expenses",
        {"trip_id": trip["id"], "category": "toll", "amount": D("10"), "description": "t", "incurred_at": world.now},
    )
    world.call("driver", "POST", f"deliveries/{delivery['id']}/outcome", {"outcome": "delivered", "proof": PROOF})
    world.act(trip, "complete", {"end_odometer_km": D("1100")})
    costs = world.call("fleet_manager", "GET", f"trips/{trip['id']}/costs")
    assert (costs["total_cost"], costs["distance_km"], costs["cost_per_km"]) == ("50.00", "100", "0.50")


def test_incident_needs_actions_closed_and_critical_blocks_dispatch(world):
    vehicle, driver = world.vehicle(), world.driver()
    incident = world.call(
        "dispatcher",
        "POST",
        "incidents",
        {
            "kind": "accident",
            "severity": "critical",
            "description": "d",
            "occurred_at": world.now,
            "vehicle_id": vehicle["id"],
        },
    )
    assert incident["reference"] == "INC-00001"
    trip = world.trip(vehicle, driver)
    world.act(trip, "schedule")
    with pytest.raises(RuleViolation) as error:
        world.act(trip, "dispatch")
    assert codes(error) == {"open_incident"}
    base = f"incidents/{incident['id']}"
    action = world.call(
        "dispatcher",
        "POST",
        f"{base}/actions",
        {
            "description": "Inspect",
            "assignee_id": world.users["operations_analyst"]["id"],
            "due_date": world.now.date(),
        },
    )
    resolve = {"status": "resolved", "resolution": "Checked"}
    with pytest.raises(RuleViolation):
        world.call("dispatcher", "POST", f"{base}/status", resolve)
    with pytest.raises(Forbidden):
        world.call("driver", "POST", f"actions/{action['id']}/complete", {"note": "n"})
    world.call("operations_analyst", "POST", f"actions/{action['id']}/complete", {"note": "done"})
    assert world.call("dispatcher", "POST", f"{base}/status", resolve)["status"] == "resolved"
    assert world.act(trip, "dispatch")


def test_driver_cannot_see_unrelated_incident(world):
    incident = world.call(
        "dispatcher",
        "POST",
        "incidents",
        {"kind": "other", "severity": "low", "description": "d", "occurred_at": world.now},
    )
    assert world.call("driver", "GET", "incidents")["count"] == 0
    with pytest.raises(NotFound):
        world.call("driver", "GET", f"incidents/{incident['id']}")


def test_alerts_are_idempotent_and_self_resolving(world):
    driver = world.driver(expiry_days=10)
    trip = world.trip(world.vehicle(), driver)
    world.act(trip, "schedule")
    world.now += timedelta(hours=2)
    assert world.call("dispatcher", "POST", "alerts/refresh") == {"created": 2, "resolved": 0, "open": 2}
    assert world.call("dispatcher", "POST", "alerts/refresh")["created"] == 0
    first = world.call("dispatcher", "GET", "alerts", query={"kind": "trip_delayed"})["results"][0]
    world.call("dispatcher", "POST", f"alerts/{first['id']}/acknowledge")
    world.act(trip, "cancel", {"reason": "r"})
    world.call(
        "fleet_manager",
        "PATCH",
        f"drivers/{driver['id']}",
        {"license_expiry": world.now.date() + timedelta(days=400)},
    )
    assert world.call("dispatcher", "POST", "alerts/refresh") == {"created": 0, "resolved": 2, "open": 0}


# --- listing --------------------------------------------------------------------


def test_pagination_filter_search_ordering(world):
    for index in range(5):
        world.vehicle(f"PG-{index}", kind="van" if index % 2 else "rigid_truck")
    page = world.call(
        "fleet_manager", "GET", "vehicles", query={"page": "2", "page_size": "2", "ordering": "registration_number"}
    )
    assert (page["count"], [v["registration_number"] for v in page["results"]]) == (5, ["PG-2", "PG-3"])
    assert world.call("fleet_manager", "GET", "vehicles", query={"vehicle_type": "van"})["count"] == 2
    assert world.call("fleet_manager", "GET", "vehicles", query={"search": "pg-4"})["count"] == 1


@pytest.mark.parametrize(
    "query", [{"page": "0"}, {"page_size": "101"}, {"page": "x"}, {"colour": "red"}, {"ordering": "password_hash"}]
)
def test_bad_query_parameters(world, query):
    with pytest.raises(ValidationFailed):
        world.call("fleet_manager", "GET", "vehicles", query=query)


def test_missing_record(world):
    with pytest.raises(NotFound):
        world.call("fleet_manager", "GET", "vehicles/999")
