"""Vehicles and drivers."""

from ..errors import Conflict, RuleViolation, ValidationFailed
from ..rules import ACTIVE_TRIP, RESERVING_TRIP, VEHICLE_MANUAL_TRANSITIONS, check_transition, license_state
from . import ensure_unique, must_get


def normalise_registration(value):
    cleaned = "".join(value.upper().split())
    if not cleaned:
        raise ValidationFailed("Registration number is required.", {"registration_number": ["Required."]})
    return cleaned


def create_vehicle(ctx, **data):
    data["registration_number"] = normalise_registration(data["registration_number"])
    ensure_unique(ctx, "vehicles", "registration_number", data["registration_number"], "Registration number")
    if data["acquisition_date"] > ctx.today:
        raise ValidationFailed("Acquisition date cannot be in the future.", {"acquisition_date": ["Future date."]})
    vehicle = ctx.store.insert("vehicles", {**data, "status": "available", "created_at": ctx.now})
    _history(ctx, vehicle["id"], None, "available", "Vehicle registered")
    return vehicle


def update_vehicle(ctx, vehicle_id, **changes):
    vehicle = must_get(ctx, "vehicles", vehicle_id, "Vehicle", for_update=True)
    if "registration_number" in changes:
        changes["registration_number"] = normalise_registration(changes["registration_number"])
        ensure_unique(
            ctx,
            "vehicles",
            "registration_number",
            changes["registration_number"],
            "Registration number",
            exclude_id=vehicle_id,
        )
    if "odometer_km" in changes and changes["odometer_km"] < vehicle["odometer_km"]:
        raise RuleViolation("Odometer cannot decrease.", code="odometer_regression")
    if "capacity_kg" in changes or "vehicle_type" in changes:
        if ctx.store.select("trips", vehicle_id=vehicle_id, status__in=RESERVING_TRIP):
            raise Conflict("Capacity and type are locked while the vehicle has scheduled or active trips.")
    return ctx.store.update("vehicles", vehicle_id, changes)


def _history(ctx, vehicle_id, old, new, reason):
    ctx.store.insert(
        "vehicle_status_history",
        {
            "vehicle_id": vehicle_id,
            "from_status": old,
            "to_status": new,
            "reason": reason,
            "changed_by_id": ctx.actor["id"] if ctx.actor else None,
            "changed_at": ctx.now,
        },
    )


def set_vehicle_status(ctx, vehicle, status, reason):
    """System transition used by trips and maintenance; records history."""
    if vehicle["status"] == status:
        return vehicle
    _history(ctx, vehicle["id"], vehicle["status"], status, reason)
    return ctx.store.update("vehicles", vehicle["id"], {"status": status})


def change_vehicle_status(ctx, vehicle_id, *, status, reason):
    vehicle = must_get(ctx, "vehicles", vehicle_id, "Vehicle", for_update=True)
    check_transition(VEHICLE_MANUAL_TRANSITIONS, vehicle["status"], status, "Vehicle")
    if status == "available" and ctx.store.select("work_orders", vehicle_id=vehicle_id, status="in_progress"):
        raise Conflict("Complete or cancel the in-progress work order first.")
    if status == "retired" and ctx.store.select("trips", vehicle_id=vehicle_id, status__in=RESERVING_TRIP):
        raise Conflict("Reassign or cancel the vehicle's scheduled trips before retiring it.")
    return set_vehicle_status(ctx, vehicle, status, reason)


def _check_driver_user(ctx, user_id, exclude_id=None):
    if user_id is None:
        return
    user = must_get(ctx, "users", user_id, "User")
    if user["role"] != "driver":
        raise ValidationFailed("Linked user must have the driver role.", {"user_id": ["Not a driver."]})
    ensure_unique(ctx, "drivers", "user_id", user_id, "Linked user", exclude_id=exclude_id)


def create_driver(ctx, **data):
    data.setdefault("user_id", None)
    data.setdefault("employment_status", "active")
    for field, label in (("employee_code", "Employee code"), ("license_number", "Licence number")):
        data[field] = data[field].strip().upper()
        ensure_unique(ctx, "drivers", field, data[field], label)
    _check_driver_user(ctx, data["user_id"])
    return ctx.store.insert("drivers", {**data, "created_at": ctx.now})


def update_driver(ctx, driver_id, **changes):
    driver = must_get(ctx, "drivers", driver_id, "Driver", for_update=True)
    for field, label in (("employee_code", "Employee code"), ("license_number", "Licence number")):
        if field in changes:
            changes[field] = changes[field].strip().upper()
            ensure_unique(ctx, "drivers", field, changes[field], label, exclude_id=driver_id)
    if "user_id" in changes:
        _check_driver_user(ctx, changes["user_id"], exclude_id=driver_id)
    if changes.get("employment_status", driver["employment_status"]) == "terminated":
        if ctx.store.select("trips", driver_id=driver_id, status__in=RESERVING_TRIP):
            raise Conflict("Reassign or cancel the driver's trips before termination.")
    return ctx.store.update("drivers", driver_id, changes)


def driver_view(ctx, driver):
    """Adds derived availability and licence state."""
    active = ctx.store.select("trips", driver_id=driver["id"], status__in=ACTIVE_TRIP)
    state = license_state(driver["license_expiry"], ctx.today)
    if active:
        availability = "on_trip"
    elif driver["employment_status"] != "active" or state == "expired":
        availability = "unavailable"
    else:
        availability = "available"
    return {
        **driver,
        "license_state": state,
        "availability": availability,
        "active_trip_id": active[0]["id"] if active else None,
    }
