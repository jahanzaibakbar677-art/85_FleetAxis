"""Trip planning and the dispatch workflow, including deliveries."""

from datetime import timedelta
from decimal import Decimal

from ..errors import Conflict, Forbidden, NotFound, RuleViolation, ValidationFailed
from ..rules import ACTIVE_TRIP, RESERVING_TRIP, TRIP_TRANSITIONS, assignment_blockers, check_transition
from . import ensure_unique, must_get, own_driver
from .fleet import set_vehicle_status

DISPATCH_LEAD = timedelta(hours=24)


def get_trip(ctx, trip_id, for_update=False):
    """Drivers only ever see their own trips; others get 404 so existence is not disclosed."""
    trip = must_get(ctx, "trips", trip_id, "Trip", for_update=for_update)
    mine = own_driver(ctx)
    if mine is not None and trip["driver_id"] != mine["id"]:
        raise NotFound(f"Trip {trip_id} was not found.")
    return trip


def load_kg(ctx, trip_id):
    rows = ctx.store.select("deliveries", trip_id=trip_id)
    return sum((d["weight_kg"] for d in rows if d["status"] != "cancelled"), Decimal(0))


def blockers(ctx, trip, for_dispatch, lock=False):
    vehicle = ctx.store.get("vehicles", trip["vehicle_id"], for_update=lock) if trip["vehicle_id"] else None
    driver = ctx.store.get("drivers", trip["driver_id"], for_update=lock) if trip["driver_id"] else None
    others, schedules, defects, incidents = {}, [], [], []
    if vehicle:
        for t in ctx.store.select("trips", vehicle_id=vehicle["id"], status__in=RESERVING_TRIP):
            others[t["id"]] = t
        schedules = ctx.store.select("maintenance_schedules", vehicle_id=vehicle["id"], is_active=True)
        defects = ctx.store.select("defects", vehicle_id=vehicle["id"], status__in=("open", "in_repair"))
        incidents = ctx.store.select("incidents", vehicle_id=vehicle["id"])
    if driver:
        for t in ctx.store.select("trips", driver_id=driver["id"], status__in=RESERVING_TRIP):
            others[t["id"]] = t
    found = assignment_blockers(
        trip=trip,
        vehicle=vehicle,
        driver=driver,
        load_kg=load_kg(ctx, trip["id"]),
        other_trips=list(others.values()),
        schedules=schedules,
        defects=defects,
        incidents=incidents,
        today=ctx.today,
        for_dispatch=for_dispatch,
    )
    if for_dispatch:
        if trip["planned_start"] - ctx.now > DISPATCH_LEAD:
            found.append({"code": "too_early", "message": "Dispatch opens 24 hours before the planned start."})
        if trip["planned_end"] <= ctx.now:
            found.append({"code": "window_expired", "message": "The planned window has passed; replan the trip."})
    return found


def _require_clear(ctx, trip, for_dispatch):
    found = blockers(ctx, trip, for_dispatch, lock=True)
    if found:
        raise RuleViolation(
            "The vehicle and driver cannot take this trip.", {"blockers": found}, code="assignment_blocked"
        )


def _event(ctx, trip_id, old, new, note):
    ctx.store.insert(
        "trip_events",
        {
            "trip_id": trip_id,
            "from_status": old,
            "to_status": new,
            "note": note or "",
            "actor_id": ctx.actor["id"],
            "created_at": ctx.now,
        },
    )


def _move(ctx, trip, status, note, **changes):
    check_transition(TRIP_TRANSITIONS, trip["status"], status, "Trip")
    _event(ctx, trip["id"], trip["status"], status, note)
    return ctx.store.update("trips", trip["id"], {**changes, "status": status})


def _check_window(start, end):
    if end <= start:
        raise ValidationFailed("Planned end must be after planned start.", {"planned_end": ["Too early."]})


def create_trip(ctx, **data):
    data["reference"] = data["reference"].strip().upper()
    ensure_unique(ctx, "trips", "reference", data["reference"], "Trip reference")
    _check_window(data["planned_start"], data["planned_end"])
    data.setdefault("vehicle_id", None)
    data.setdefault("driver_id", None)
    if data["vehicle_id"]:
        must_get(ctx, "vehicles", data["vehicle_id"], "Vehicle")
    if data["driver_id"]:
        must_get(ctx, "drivers", data["driver_id"], "Driver")
    trip = ctx.store.insert(
        "trips",
        {
            **data,
            "status": "draft",
            "actual_start": None,
            "actual_end": None,
            "start_odometer_km": None,
            "end_odometer_km": None,
            "revised_eta": None,
            "was_delayed": False,
            "cancellation_reason": None,
            "created_by_id": ctx.actor["id"],
            "created_at": ctx.now,
        },
    )
    _event(ctx, trip["id"], None, "draft", "Trip created")
    return trip


def update_trip(ctx, trip_id, **changes):
    """Draft and scheduled trips are editable; a scheduled trip must stay eligible."""
    trip = get_trip(ctx, trip_id, for_update=True)
    if trip["status"] not in ("draft", "scheduled"):
        raise RuleViolation(f"A {trip['status']} trip cannot be edited.")
    merged = {**trip, **changes}
    _check_window(merged["planned_start"], merged["planned_end"])
    for key, table, label in (("vehicle_id", "vehicles", "Vehicle"), ("driver_id", "drivers", "Driver")):
        if changes.get(key):
            must_get(ctx, table, changes[key], label)
    if trip["status"] == "scheduled":
        _require_clear(ctx, merged, for_dispatch=False)
    return ctx.store.update("trips", trip_id, changes)


def schedule(ctx, trip_id, note=""):
    trip = get_trip(ctx, trip_id, for_update=True)
    check_transition(TRIP_TRANSITIONS, trip["status"], "scheduled", "Trip")
    if trip["planned_end"] <= ctx.now:
        raise RuleViolation("The planned window is already in the past.")
    _require_clear(ctx, trip, for_dispatch=False)
    return _move(ctx, trip, "scheduled", note)


def unschedule(ctx, trip_id, note=""):
    return _move(ctx, get_trip(ctx, trip_id, for_update=True), "draft", note)


def dispatch(ctx, trip_id, note=""):
    trip = get_trip(ctx, trip_id, for_update=True)
    check_transition(TRIP_TRANSITIONS, trip["status"], "dispatched", "Trip")
    _require_clear(ctx, trip, for_dispatch=True)
    vehicle = ctx.store.get("vehicles", trip["vehicle_id"], for_update=True)
    set_vehicle_status(ctx, vehicle, "on_trip", f"Dispatched on {trip['reference']}")
    return _move(ctx, trip, "dispatched", note, start_odometer_km=vehicle["odometer_km"])


def start(ctx, trip_id, note=""):
    trip = get_trip(ctx, trip_id, for_update=True)
    if trip["status"] != "dispatched":
        raise RuleViolation("Only a dispatched trip can be started.", code="invalid_transition")
    return _move(ctx, trip, "in_transit", note, actual_start=ctx.now)


def delay(ctx, trip_id, *, note, revised_eta):
    trip = get_trip(ctx, trip_id, for_update=True)
    if revised_eta <= ctx.now:
        raise ValidationFailed("Revised ETA must be in the future.", {"revised_eta": ["In the past."]})
    return _move(ctx, trip, "delayed", note, revised_eta=revised_eta, was_delayed=True)


def resume(ctx, trip_id, note=""):
    """Leaves 'delayed'. A trip delayed before departure records its departure now."""
    trip = get_trip(ctx, trip_id, for_update=True)
    if trip["status"] != "delayed":
        raise RuleViolation("Only a delayed trip can be resumed.", code="invalid_transition")
    return _move(ctx, trip, "in_transit", note, actual_start=trip["actual_start"] or ctx.now)


def complete(ctx, trip_id, *, end_odometer_km, note=""):
    trip = get_trip(ctx, trip_id, for_update=True)
    check_transition(TRIP_TRANSITIONS, trip["status"], "completed", "Trip")
    if trip["actual_start"] is None:
        raise RuleViolation("The trip has not departed.", code="not_departed")
    if end_odometer_km < trip["start_odometer_km"]:
        raise RuleViolation("End odometer is below the start reading.", code="odometer_regression")
    pending = ctx.store.select("deliveries", trip_id=trip_id, status="pending")
    if pending:
        raise RuleViolation(
            "Record an outcome for every delivery first.",
            {"pending_deliveries": [d["reference"] for d in pending]},
            code="deliveries_pending",
        )
    vehicle = ctx.store.get("vehicles", trip["vehicle_id"], for_update=True)
    ctx.store.update("vehicles", vehicle["id"], {"odometer_km": max(vehicle["odometer_km"], end_odometer_km)})
    set_vehicle_status(ctx, ctx.store.get("vehicles", vehicle["id"]), "available", f"Completed {trip['reference']}")
    late = trip["was_delayed"] or ctx.now > trip["planned_end"]
    return _move(ctx, trip, "completed", note, actual_end=ctx.now, end_odometer_km=end_odometer_km, was_delayed=late)


def cancel(ctx, trip_id, *, reason):
    trip = get_trip(ctx, trip_id, for_update=True)
    check_transition(TRIP_TRANSITIONS, trip["status"], "cancelled", "Trip")
    for delivery in ctx.store.select("deliveries", trip_id=trip_id, status="pending"):
        _delivery_move(ctx, delivery, "cancelled", "Trip cancelled", outcome_reason="Trip cancelled")
    if trip["status"] in ACTIVE_TRIP:
        vehicle = ctx.store.get("vehicles", trip["vehicle_id"], for_update=True)
        if vehicle["status"] == "on_trip":
            set_vehicle_status(ctx, vehicle, "available", f"Cancelled {trip['reference']}")
    return _move(
        ctx,
        trip,
        "cancelled",
        reason,
        cancellation_reason=reason,
        actual_end=ctx.now if trip["actual_start"] else None,
    )


# --- Deliveries ---------------------------------------------------------------


def get_delivery(ctx, delivery_id, for_update=False):
    delivery = must_get(ctx, "deliveries", delivery_id, "Delivery", for_update=for_update)
    mine = own_driver(ctx)
    if mine is not None and ctx.store.get("trips", delivery["trip_id"])["driver_id"] != mine["id"]:
        raise NotFound(f"Delivery {delivery_id} was not found.")
    return delivery


def _delivery_event(ctx, delivery_id, old, new, note):
    ctx.store.insert(
        "delivery_events",
        {
            "delivery_id": delivery_id,
            "from_status": old,
            "to_status": new,
            "note": note,
            "actor_id": ctx.actor["id"],
            "created_at": ctx.now,
        },
    )


def _delivery_move(ctx, delivery, status, note, **changes):
    _delivery_event(ctx, delivery["id"], delivery["status"], status, note)
    return ctx.store.update("deliveries", delivery["id"], {**changes, "status": status})


def _add_delivery(ctx, trip, values):
    if trip["status"] not in ("draft", "scheduled"):
        raise RuleViolation("Deliveries can only be added to draft or scheduled trips.")
    if trip["vehicle_id"]:
        vehicle = ctx.store.get("vehicles", trip["vehicle_id"], for_update=True)
        total = load_kg(ctx, trip["id"]) + values["weight_kg"]
        if total > vehicle["capacity_kg"]:
            raise RuleViolation(
                f"Load {total} kg exceeds capacity {vehicle['capacity_kg']} kg.", code="over_capacity"
            )
    values["reference"] = values["reference"].strip().upper()
    ensure_unique(ctx, "deliveries", "reference", values["reference"], "Delivery reference")
    delivery = ctx.store.insert(
        "deliveries",
        {
            "redelivery_of_id": None,
            **values,
            "trip_id": trip["id"],
            "status": "pending",
            "delivered_quantity": 0,
            "is_delayed": False,
            "outcome_reason": None,
            "delivered_at": None,
            "created_at": ctx.now,
        },
    )
    _delivery_event(ctx, delivery["id"], None, "pending", "Delivery created")
    return delivery


def create_delivery(ctx, *, trip_id, **values):
    return _add_delivery(ctx, get_trip(ctx, trip_id, for_update=True), values)


def remove_delivery(ctx, delivery_id):
    delivery = get_delivery(ctx, delivery_id, for_update=True)
    trip = ctx.store.get("trips", delivery["trip_id"])
    if delivery["status"] != "pending" or trip["status"] not in ("draft", "scheduled"):
        raise RuleViolation("Only pending deliveries on unstarted trips can be cancelled.")
    return _delivery_move(
        ctx, delivery, "cancelled", "Cancelled before departure", outcome_reason="Cancelled before departure"
    )


def record_outcome(ctx, delivery_id, *, outcome, delivered_quantity=None, reason=None, proof=None):
    delivery = get_delivery(ctx, delivery_id, for_update=True)
    trip = ctx.store.get("trips", delivery["trip_id"], for_update=True)
    if delivery["status"] != "pending":
        raise Conflict("An outcome was already recorded for this delivery.")
    if trip["status"] not in ("in_transit", "delayed") or trip["actual_start"] is None:
        raise RuleViolation("Outcomes can only be recorded after the trip has departed.", code="not_departed")
    if outcome == "delivered":
        quantity = delivery["quantity"]
        if delivered_quantity not in (None, quantity):
            raise ValidationFailed(
                "A full delivery must cover the whole quantity.", {"delivered_quantity": [f"Expected {quantity}."]}
            )
    elif outcome == "partial":
        quantity = delivered_quantity
        if quantity is None or not 0 < quantity < delivery["quantity"]:
            raise ValidationFailed(
                "Partial quantity must be between 1 and quantity - 1.", {"delivered_quantity": ["Out of range."]}
            )
    elif outcome == "failed":
        quantity = 0
        if delivered_quantity not in (None, 0) or proof:
            raise ValidationFailed("A failed delivery has no delivered quantity or proof.")
    else:
        raise ValidationFailed("Unknown outcome.", {"outcome": ["Use delivered, partial or failed."]})
    if outcome != "delivered" and not (reason or "").strip():
        raise ValidationFailed("A reason is required.", {"reason": ["Required."]})
    if outcome != "failed":
        if not proof:
            raise ValidationFailed("Proof of delivery is required.", {"proof": ["Required."]})
        ctx.store.insert(
            "delivery_proofs",
            {
                "note": "",
                **proof,
                "delivery_id": delivery_id,
                "recorded_by_id": ctx.actor["id"],
                "recorded_at": ctx.now,
            },
        )
    return _delivery_move(
        ctx,
        delivery,
        outcome,
        reason or "Delivered in full",
        delivered_quantity=quantity,
        outcome_reason=reason,
        delivered_at=ctx.now if quantity else None,
        is_delayed=delivery["is_delayed"] or ctx.now > trip["planned_end"],
    )


def flag_delayed(ctx, delivery_id, *, reason):
    delivery = get_delivery(ctx, delivery_id, for_update=True)
    if delivery["status"] != "pending":
        raise RuleViolation("Only pending deliveries can be flagged as delayed.")
    _delivery_event(ctx, delivery_id, "pending", "pending", f"Delayed: {reason}")
    return ctx.store.update("deliveries", delivery_id, {"is_delayed": True, "outcome_reason": reason})


def redeliver(ctx, delivery_id, *, trip_id, reference):
    """Moves the undelivered balance of a failed, partial or cancelled delivery onto another trip."""
    source = get_delivery(ctx, delivery_id, for_update=True)
    if source["status"] not in ("failed", "partial", "cancelled"):
        raise RuleViolation("Only failed, partial or cancelled deliveries can be re-delivered.")
    if ctx.store.select("deliveries", redelivery_of_id=delivery_id):
        raise Conflict("A re-delivery already exists for this delivery.")
    remaining = source["quantity"] - source["delivered_quantity"]
    weight = (source["weight_kg"] * remaining / source["quantity"]).quantize(Decimal("0.01"))
    values = {k: source[k] for k in ("recipient_name", "recipient_contact", "address")}
    values.update(
        reference=reference, quantity=remaining, weight_kg=max(weight, Decimal("0.01")), redelivery_of_id=delivery_id
    )
    return _add_delivery(ctx, get_trip(ctx, trip_id, for_update=True), values)


def require_own_trip(ctx, trip_id):
    if ctx.actor["role"] == "driver" and trip_id is None:
        raise Forbidden("Drivers must reference one of their own trips.")
    return get_trip(ctx, trip_id) if trip_id is not None else None
