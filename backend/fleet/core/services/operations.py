"""Maintenance, defects, fuel, expenses, incidents and alerts."""

from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from ..errors import Conflict, Forbidden, NotFound, RuleViolation, ValidationFailed
from ..permissions import has
from ..rules import (
    INCIDENT_TRANSITIONS,
    LICENSE_WARNING_DAYS,
    WORK_ORDER_TRANSITIONS,
    check_transition,
    fuel_efficiency,
    license_state,
    money,
    overdue_reasons,
)
from . import must_get, own_driver
from .fleet import set_vehicle_status
from .trips import get_trip, require_own_trip

# --- Maintenance --------------------------------------------------------------


def schedule_view(ctx, schedule):
    vehicle = ctx.store.get("vehicles", schedule["vehicle_id"])
    reasons = overdue_reasons(schedule, vehicle["odometer_km"], ctx.today)
    return {**schedule, "is_overdue": bool(reasons), "overdue_reasons": reasons}


def create_schedule(ctx, **data):
    vehicle = must_get(ctx, "vehicles", data["vehicle_id"], "Vehicle")
    for key in ("interval_days", "interval_km", "next_due_date", "next_due_km"):
        data.setdefault(key, None)
    if data["interval_days"] is None and data["interval_km"] is None:
        raise ValidationFailed("Provide interval_days or interval_km.", {"interval_days": ["Required."]})
    if data["next_due_date"] is None and data["interval_days"]:
        data["next_due_date"] = ctx.today + timedelta(days=data["interval_days"])
    if data["next_due_km"] is None and data["interval_km"]:
        data["next_due_km"] = vehicle["odometer_km"] + data["interval_km"]
    if ctx.store.select("maintenance_schedules", vehicle_id=data["vehicle_id"], name=data["name"]):
        raise Conflict("This vehicle already has a schedule with that name.", code="duplicate")
    return ctx.store.insert("maintenance_schedules", {**data, "is_active": True})


def update_schedule(ctx, schedule_id, **changes):
    must_get(ctx, "maintenance_schedules", schedule_id, "Schedule", for_update=True)
    return ctx.store.update("maintenance_schedules", schedule_id, changes)


def create_work_order(ctx, *, vehicle_id, kind, description, scheduled_for, schedule_id=None, defect_ids=()):
    must_get(ctx, "vehicles", vehicle_id, "Vehicle")
    if schedule_id is not None:
        if must_get(ctx, "maintenance_schedules", schedule_id, "Schedule")["vehicle_id"] != vehicle_id:
            raise ValidationFailed("Schedule belongs to another vehicle.", {"schedule_id": ["Mismatch."]})
    defects = [must_get(ctx, "defects", pk, "Defect", for_update=True) for pk in set(defect_ids)]
    if any(d["vehicle_id"] != vehicle_id or d["status"] != "open" for d in defects):
        raise ValidationFailed("Defects must be open and belong to the vehicle.", {"defect_ids": ["Invalid."]})
    order = ctx.store.insert(
        "work_orders",
        {
            "vehicle_id": vehicle_id,
            "schedule_id": schedule_id,
            "kind": kind,
            "description": description,
            "status": "open",
            "scheduled_for": scheduled_for,
            "started_at": None,
            "completed_at": None,
            "cost": None,
            "service_notes": None,
            "created_by_id": ctx.actor["id"],
            "created_at": ctx.now,
        },
    )
    for defect in defects:
        ctx.store.update("defects", defect["id"], {"status": "in_repair", "work_order_id": order["id"]})
    return order


def start_work_order(ctx, order_id):
    order = must_get(ctx, "work_orders", order_id, "Work order", for_update=True)
    check_transition(WORK_ORDER_TRANSITIONS, order["status"], "in_progress", "Work order")
    vehicle = ctx.store.get("vehicles", order["vehicle_id"], for_update=True)
    if vehicle["status"] in ("on_trip", "retired"):
        raise Conflict(f"Work cannot start while the vehicle is '{vehicle['status']}'.")
    set_vehicle_status(ctx, vehicle, "in_maintenance", f"Work order #{order_id} started")
    return ctx.store.update("work_orders", order_id, {"status": "in_progress", "started_at": ctx.now})


def _release_vehicle(ctx, vehicle_id, reason):
    vehicle = ctx.store.get("vehicles", vehicle_id, for_update=True)
    if vehicle["status"] == "in_maintenance" and not ctx.store.select(
        "work_orders", vehicle_id=vehicle_id, status="in_progress"
    ):
        set_vehicle_status(ctx, vehicle, "available", reason)


def complete_work_order(ctx, order_id, *, cost, service_notes):
    order = must_get(ctx, "work_orders", order_id, "Work order", for_update=True)
    check_transition(WORK_ORDER_TRANSITIONS, order["status"], "completed", "Work order")
    order = ctx.store.update(
        "work_orders",
        order_id,
        {"status": "completed", "completed_at": ctx.now, "cost": money(cost), "service_notes": service_notes},
    )
    for defect in ctx.store.select("defects", work_order_id=order_id, status="in_repair"):
        ctx.store.update("defects", defect["id"], {"status": "resolved", "resolved_at": ctx.now})
    if order["schedule_id"]:
        plan = ctx.store.get("maintenance_schedules", order["schedule_id"], for_update=True)
        vehicle = ctx.store.get("vehicles", order["vehicle_id"])
        changes = {}
        if plan["interval_days"]:
            changes["next_due_date"] = ctx.today + timedelta(days=plan["interval_days"])
        if plan["interval_km"]:
            changes["next_due_km"] = vehicle["odometer_km"] + plan["interval_km"]
        ctx.store.update("maintenance_schedules", plan["id"], changes)
    _release_vehicle(ctx, order["vehicle_id"], f"Work order #{order_id} completed")
    return order


def cancel_work_order(ctx, order_id, *, reason):
    order = must_get(ctx, "work_orders", order_id, "Work order", for_update=True)
    check_transition(WORK_ORDER_TRANSITIONS, order["status"], "cancelled", "Work order")
    order = ctx.store.update("work_orders", order_id, {"status": "cancelled", "service_notes": reason})
    for defect in ctx.store.select("defects", work_order_id=order_id, status="in_repair"):
        ctx.store.update("defects", defect["id"], {"status": "open", "work_order_id": None})
    _release_vehicle(ctx, order["vehicle_id"], f"Work order #{order_id} cancelled")
    return order


def _driver_vehicle_ids(ctx, driver):
    return {t["vehicle_id"] for t in ctx.store.select("trips", driver_id=driver["id"]) if t["vehicle_id"]}


def report_defect(ctx, *, vehicle_id, severity, description):
    must_get(ctx, "vehicles", vehicle_id, "Vehicle")
    mine = own_driver(ctx)
    if mine is not None and vehicle_id not in _driver_vehicle_ids(ctx, mine):
        raise Forbidden("Drivers can only report defects on vehicles from their trips.")
    return ctx.store.insert(
        "defects",
        {
            "vehicle_id": vehicle_id,
            "reported_by_id": ctx.actor["id"],
            "severity": severity,
            "description": description,
            "status": "open",
            "work_order_id": None,
            "created_at": ctx.now,
            "resolved_at": None,
        },
    )


def dismiss_defect(ctx, defect_id):
    defect = must_get(ctx, "defects", defect_id, "Defect", for_update=True)
    if defect["status"] != "open":
        raise RuleViolation("Only open defects can be dismissed.")
    return ctx.store.update("defects", defect_id, {"status": "dismissed", "resolved_at": ctx.now})


# --- Fuel and expenses --------------------------------------------------------


def record_fuel(
    ctx,
    *,
    vehicle_id,
    filled_at,
    litres,
    total_cost,
    odometer_km,
    is_full_tank,
    station,
    receipt_reference,
    trip_id=None,
):
    vehicle = must_get(ctx, "vehicles", vehicle_id, "Vehicle", for_update=True)
    trip = require_own_trip(ctx, trip_id)
    if trip and trip["vehicle_id"] != vehicle_id:
        raise ValidationFailed("Trip used a different vehicle.", {"trip_id": ["Mismatch."]})
    if filled_at > ctx.now:
        raise ValidationFailed("Fill time cannot be in the future.", {"filled_at": ["Future."]})
    if ctx.store.select("fuel_records", vehicle_id=vehicle_id, receipt_reference=receipt_reference):
        raise Conflict("This receipt was already recorded for the vehicle.", code="duplicate")
    for other in ctx.store.select("fuel_records", vehicle_id=vehicle_id):
        earlier_higher = other["filled_at"] < filled_at and other["odometer_km"] > odometer_km
        later_lower = other["filled_at"] > filled_at and other["odometer_km"] < odometer_km
        if earlier_higher or later_lower:
            raise RuleViolation(
                "Odometer reading is inconsistent with other fuel records.",
                {"conflicting_record_id": other["id"]},
                code="odometer_regression",
            )
    record = ctx.store.insert(
        "fuel_records",
        {
            "vehicle_id": vehicle_id,
            "trip_id": trip_id,
            "driver_id": trip["driver_id"] if trip else None,
            "filled_at": filled_at,
            "litres": litres,
            "total_cost": money(total_cost),
            "odometer_km": odometer_km,
            "is_full_tank": is_full_tank,
            "station": station,
            "receipt_reference": receipt_reference,
            "created_by_id": ctx.actor["id"],
        },
    )
    if odometer_km > vehicle["odometer_km"]:
        ctx.store.update("vehicles", vehicle_id, {"odometer_km": odometer_km})
    return record


def vehicle_efficiency(ctx, vehicle_id):
    must_get(ctx, "vehicles", vehicle_id, "Vehicle")
    return {"vehicle_id": vehicle_id, **fuel_efficiency(ctx.store.select("fuel_records", vehicle_id=vehicle_id))}


def add_expense(ctx, *, trip_id, category, amount, description, incurred_at):
    trip = get_trip(ctx, trip_id)
    if trip["status"] in ("draft", "cancelled") and trip["actual_start"] is None:
        raise RuleViolation(f"Expenses cannot be added to a {trip['status']} trip that never departed.")
    return ctx.store.insert(
        "trip_expenses",
        {
            "trip_id": trip_id,
            "category": category,
            "amount": money(amount),
            "description": description,
            "incurred_at": incurred_at,
            "created_by_id": ctx.actor["id"],
        },
    )


def trip_costs(ctx, trip_id):
    """Total = fuel linked to the trip + recorded trip expenses."""
    trip = get_trip(ctx, trip_id)
    fuel = sum((r["total_cost"] for r in ctx.store.select("fuel_records", trip_id=trip_id)), Decimal(0))
    by_category = {}
    for row in ctx.store.select("trip_expenses", trip_id=trip_id):
        by_category[row["category"]] = by_category.get(row["category"], Decimal(0)) + row["amount"]
    expenses = sum(by_category.values(), Decimal(0))
    distance = None
    if trip["end_odometer_km"] is not None:
        distance = trip["end_odometer_km"] - trip["start_odometer_km"]
    total = fuel + expenses
    return {
        "trip_id": trip_id,
        "fuel_cost": money(fuel),
        "expense_cost": money(expenses),
        "expenses_by_category": by_category,
        "total_cost": money(total),
        "distance_km": distance,
        "cost_per_km": money(total / distance) if distance else None,
    }


# --- Incidents ----------------------------------------------------------------


def get_incident(ctx, incident_id, for_update=False):
    incident = must_get(ctx, "incidents", incident_id, "Incident", for_update=for_update)
    if incident["id"] not in visible_incident_ids(ctx, [incident]):
        raise NotFound(f"Incident {incident_id} was not found.")
    return incident


def visible_incident_ids(ctx, rows):
    mine = own_driver(ctx)
    if mine is None:
        return [r["id"] for r in rows]
    return [r["id"] for r in rows if r["driver_id"] == mine["id"] or r["reported_by_id"] == ctx.actor["id"]]


def report_incident(ctx, *, kind, severity, description, occurred_at, vehicle_id=None, driver_id=None, trip_id=None):
    if occurred_at > ctx.now:
        raise ValidationFailed("Incident time cannot be in the future.", {"occurred_at": ["Future."]})
    trip = require_own_trip(ctx, trip_id)
    if trip:
        for key, value in (("vehicle_id", vehicle_id), ("driver_id", driver_id)):
            if value not in (None, trip[key]):
                raise ValidationFailed("Does not match the trip.", {key: ["Mismatch."]})
        vehicle_id, driver_id = trip["vehicle_id"], trip["driver_id"]
    if vehicle_id:
        must_get(ctx, "vehicles", vehicle_id, "Vehicle")
    if driver_id:
        must_get(ctx, "drivers", driver_id, "Driver")
    incident = ctx.store.insert(
        "incidents",
        {
            "reference": f"TMP-{uuid4().hex[:20]}",
            "kind": kind,
            "severity": severity,
            "description": description,
            "vehicle_id": vehicle_id,
            "driver_id": driver_id,
            "trip_id": trip_id,
            "status": "open",
            "occurred_at": occurred_at,
            "resolution": None,
            "resolved_at": None,
            "reported_by_id": ctx.actor["id"],
            "created_at": ctx.now,
        },
    )
    return ctx.store.update("incidents", incident["id"], {"reference": f"INC-{incident['id']:05d}"})


def add_action(ctx, incident_id, *, description, assignee_id, due_date):
    incident = get_incident(ctx, incident_id, for_update=True)
    if incident["status"] == "resolved":
        raise RuleViolation("The incident is already resolved.")
    if not must_get(ctx, "users", assignee_id, "User")["is_active"]:
        raise ValidationFailed("Assignee is inactive.", {"assignee_id": ["Inactive."]})
    return ctx.store.insert(
        "incident_actions",
        {
            "incident_id": incident_id,
            "description": description,
            "assignee_id": assignee_id,
            "due_date": due_date,
            "status": "open",
            "completion_note": None,
            "completed_at": None,
        },
    )


def complete_action(ctx, action_id, *, note):
    action = must_get(ctx, "incident_actions", action_id, "Action", for_update=True)
    if action["assignee_id"] != ctx.actor["id"] and not has(ctx.actor["role"], "incidents.manage"):
        raise Forbidden("Only the assignee or an incident manager can complete this action.")
    if action["status"] == "done":
        raise Conflict("Action is already complete.")
    return ctx.store.update(
        "incident_actions", action_id, {"status": "done", "completion_note": note, "completed_at": ctx.now}
    )


def move_incident(ctx, incident_id, *, status, resolution=None):
    incident = get_incident(ctx, incident_id, for_update=True)
    check_transition(INCIDENT_TRANSITIONS, incident["status"], status, "Incident")
    changes = {"status": status}
    if status == "resolved":
        if not (resolution or "").strip():
            raise ValidationFailed("A resolution is required.", {"resolution": ["Required."]})
        if ctx.store.select("incident_actions", incident_id=incident_id, status="open"):
            raise RuleViolation("Complete all follow-up actions first.", code="actions_open")
        changes.update(resolution=resolution, resolved_at=ctx.now)
    return ctx.store.update("incidents", incident_id, changes)


# --- Alerts -------------------------------------------------------------------


def _alert_conditions(ctx):
    for driver in ctx.store.select("drivers", license_expiry__lte=ctx.today + timedelta(days=LICENSE_WARNING_DAYS)):
        if driver["employment_status"] == "terminated":
            continue
        expired = license_state(driver["license_expiry"], ctx.today) == "expired"
        kind = "license_expired" if expired else "license_expiring"
        verb = "expired" if expired else "expires"
        yield (
            kind,
            "critical" if expired else "warning",
            "driver",
            driver["id"],
            f"Licence of {driver['full_name']} {verb} {driver['license_expiry'].isoformat()}.",
            f"{kind}:driver:{driver['id']}",
        )
    for plan in ctx.store.select("maintenance_schedules", is_active=True):
        vehicle = ctx.store.get("vehicles", plan["vehicle_id"])
        reasons = overdue_reasons(plan, vehicle["odometer_km"], ctx.today)
        if reasons and vehicle["status"] != "retired":
            yield (
                "maintenance_overdue",
                "critical",
                "vehicle",
                vehicle["id"],
                f"{vehicle['registration_number']}: '{plan['name']}' overdue ({', '.join(reasons)}).",
                f"maintenance:schedule:{plan['id']}",
            )
    for trip in ctx.store.select("trips", status__in=("scheduled", "dispatched", "in_transit", "delayed")):
        if trip["status"] == "delayed":
            why = "is marked delayed"
        elif trip["status"] in ("scheduled", "dispatched") and trip["planned_start"] < ctx.now:
            why = "has not departed by its planned start"
        elif trip["planned_end"] < ctx.now:
            why = "is past its planned end"
        else:
            continue
        yield (
            "trip_delayed",
            "warning",
            "trip",
            trip["id"],
            f"Trip {trip['reference']} {why}.",
            f"delay:trip:{trip['id']}",
        )


def refresh_alerts(ctx):
    """Idempotent: creates missing alerts and resolves those whose condition has cleared."""
    current = {c[5]: c for c in _alert_conditions(ctx)}
    existing = {a["dedup_key"]: a for a in ctx.store.select("alerts", status__in=("active", "acknowledged"))}
    created = resolved = 0
    for key, (kind, severity, entity_type, entity_id, message, _) in current.items():
        if key not in existing:
            ctx.store.insert(
                "alerts",
                {
                    "kind": kind,
                    "severity": severity,
                    "entity_type": entity_type,
                    "entity_id": entity_id,
                    "message": message,
                    "dedup_key": key,
                    "status": "active",
                    "acknowledged_by_id": None,
                    "created_at": ctx.now,
                    "resolved_at": None,
                },
            )
            created += 1
    for key, alert in existing.items():
        if key not in current:
            ctx.store.update("alerts", alert["id"], {"status": "resolved", "resolved_at": ctx.now})
            resolved += 1
    return {"created": created, "resolved": resolved, "open": len(current)}


def acknowledge_alert(ctx, alert_id):
    alert = must_get(ctx, "alerts", alert_id, "Alert", for_update=True)
    if alert["status"] != "active":
        raise RuleViolation("Only active alerts can be acknowledged.")
    return ctx.store.update("alerts", alert_id, {"status": "acknowledged", "acknowledged_by_id": ctx.actor["id"]})
