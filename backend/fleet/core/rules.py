"""Pure business rules and formulas. No persistence, no framework."""

from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from .errors import RuleViolation

ACTIVE_TRIP = ("dispatched", "in_transit", "delayed")
RESERVING_TRIP = ("scheduled", *ACTIVE_TRIP)
BLOCKING_SEVERITY = ("high", "critical")
LICENSE_WARNING_DAYS = 30

TRIP_TRANSITIONS = {
    "draft": ("scheduled", "cancelled"),
    "scheduled": ("draft", "dispatched", "cancelled"),
    "dispatched": ("in_transit", "delayed", "cancelled"),
    "in_transit": ("delayed", "completed", "cancelled"),
    "delayed": ("in_transit", "completed", "cancelled"),
    "completed": (),
    "cancelled": (),
}
VEHICLE_MANUAL_TRANSITIONS = {
    "available": ("in_maintenance", "out_of_service", "retired"),
    "in_maintenance": ("available", "out_of_service"),
    "out_of_service": ("available", "in_maintenance", "retired"),
    "on_trip": (),
    "retired": (),
}
WORK_ORDER_TRANSITIONS = {"open": ("in_progress", "cancelled"), "in_progress": ("completed", "cancelled")}
INCIDENT_TRANSITIONS = {"open": ("investigating", "resolved"), "investigating": ("resolved",)}
LICENSE_COVERS = {
    "B": ("van",),
    "C": ("van", "rigid_truck", "refrigerated"),
    "CE": ("van", "rigid_truck", "refrigerated", "articulated"),
}


def check_transition(table, current, target, entity):
    allowed = table.get(current, ())
    if target not in allowed:
        raise RuleViolation(
            f"{entity} cannot move from '{current}' to '{target}'.",
            {"current": current, "requested": target, "allowed": list(allowed)},
            code="invalid_transition",
        )


def money(value):
    return Decimal(value).quantize(Decimal("0.01"), ROUND_HALF_UP)


def ratio(numerator, denominator, places="0.1", scale=100):
    """Percentage by default. Returns None when the denominator is zero (no data is not 0%)."""
    if not denominator:
        return None
    return (Decimal(numerator) * scale / Decimal(denominator)).quantize(Decimal(places), ROUND_HALF_UP)


def windows_overlap(start_a, end_a, start_b, end_b):
    """Half-open intervals: a trip may start at the instant another ends."""
    return start_a < end_b and start_b < end_a


def overdue_reasons(schedule, odometer_km, today):
    reasons = []
    if not schedule["is_active"]:
        return reasons
    if schedule["next_due_date"] is not None and schedule["next_due_date"] < today:
        reasons.append(f"due {schedule['next_due_date'].isoformat()}")
    if schedule["next_due_km"] is not None and odometer_km >= schedule["next_due_km"]:
        reasons.append(f"due at {schedule['next_due_km']} km")
    return reasons


def license_state(expiry, today):
    """A licence is valid through its expiry date."""
    if expiry < today:
        return "expired"
    if expiry <= today + timedelta(days=LICENSE_WARNING_DAYS):
        return "expiring"
    return "valid"


def assignment_blockers(
    *, trip, vehicle, driver, load_kg, other_trips, schedules, defects, incidents, today, for_dispatch
):
    """Every reason this vehicle/driver pair cannot take the trip. Empty list means eligible."""
    out = []

    def block(code, message):
        out.append({"code": code, "message": message})

    if vehicle is None:
        block("vehicle_missing", "No vehicle assigned.")
    if driver is None:
        block("driver_missing", "No driver assigned.")
    if driver is not None:
        if driver["employment_status"] != "active":
            block("driver_unavailable", f"Driver employment status is '{driver['employment_status']}'.")
        last_day = max(trip["planned_end"].date(), today)
        if driver["license_expiry"] < last_day:
            block(
                "license_expired",
                f"Driver licence expires {driver['license_expiry'].isoformat()}, before the trip ends.",
            )
    if vehicle is not None:
        if vehicle["status"] in ("retired", "out_of_service"):
            block("vehicle_unavailable", f"Vehicle status is '{vehicle['status']}'.")
        elif for_dispatch and vehicle["status"] != "available":
            block("vehicle_unavailable", f"Vehicle status is '{vehicle['status']}'.")
        if load_kg > vehicle["capacity_kg"]:
            block("over_capacity", f"Load {load_kg} kg exceeds capacity {vehicle['capacity_kg']} kg.")
    if vehicle is not None and driver is not None:
        if vehicle["vehicle_type"] not in LICENSE_COVERS[driver["license_class"]]:
            block(
                "license_class", f"Licence class {driver['license_class']} does not cover {vehicle['vehicle_type']}."
            )
    for other in other_trips:
        if other["id"] == trip["id"]:
            continue
        overlap = other["status"] in RESERVING_TRIP and windows_overlap(
            trip["planned_start"], trip["planned_end"], other["planned_start"], other["planned_end"]
        )
        busy = for_dispatch and other["status"] in ACTIVE_TRIP
        for key, resource in (("vehicle_id", vehicle), ("driver_id", driver)):
            if resource is not None and other[key] == resource["id"] and (overlap or busy):
                name = key.removesuffix("_id")
                block(f"{name}_conflict", f"{name.title()} is committed to trip {other['reference']}.")
    if vehicle is not None and for_dispatch:
        for schedule in schedules:
            reasons = overdue_reasons(schedule, vehicle["odometer_km"], today)
            if reasons:
                block("maintenance_overdue", f"'{schedule['name']}' is overdue ({', '.join(reasons)}).")
        for defect in defects:
            if defect["status"] in ("open", "in_repair") and defect["severity"] in BLOCKING_SEVERITY:
                block("blocking_defect", f"Unresolved {defect['severity']} defect #{defect['id']}.")
        for incident in incidents:
            if (
                incident["status"] != "resolved"
                and incident["severity"] == "critical"
                and incident["kind"] in ("accident", "breakdown")
            ):
                block("open_incident", f"Unresolved critical incident {incident['reference']}.")
    return out


def fuel_efficiency(records):
    """Full-to-full method.

    Between two full-tank fills, fuel burned equals every litre added after the first full fill up to and
    including the second. L/100km = litres / distance * 100; km/L = distance / litres.
    Fills before the first full tank or after the last one are excluded.
    """
    ordered = sorted(records, key=lambda r: (r["odometer_km"], r["filled_at"]))
    distance = litres = cost = pending_litres = pending_cost = Decimal(0)
    anchor = None
    for record in ordered:
        if anchor is not None:
            pending_litres += record["litres"]
            pending_cost += record["total_cost"]
        if record["is_full_tank"]:
            if anchor is not None:
                distance += record["odometer_km"] - anchor
                litres += pending_litres
                cost += pending_cost
            anchor = record["odometer_km"]
            pending_litres = pending_cost = Decimal(0)
    return {
        "measured_distance_km": distance,
        "measured_litres": litres,
        "litres_per_100km": ratio(litres, distance, "0.01"),
        "km_per_litre": ratio(distance, litres, "0.01", 1),
        "fuel_cost_per_km": ratio(cost, distance, "0.001", 1),
    }


def merged_hours(intervals, period_start, period_end):
    """Total hours covered by the union of intervals, clipped to the period."""
    clipped = sorted(
        (max(a, period_start), min(b, period_end)) for a, b in intervals if a < period_end and b > period_start
    )
    total = timedelta()
    current = None
    for start, end in clipped:
        if current and start <= current[1]:
            current = (current[0], max(current[1], end))
        else:
            if current:
                total += current[1] - current[0]
            current = (start, end)
    if current:
        total += current[1] - current[0]
    return (Decimal(int(total.total_seconds())) / 3600).quantize(Decimal("0.1"), ROUND_HALF_UP)
