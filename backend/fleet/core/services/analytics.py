"""Reporting. All periods are [date_from 00:00 UTC, date_to + 1 day 00:00 UTC), capped at the current time."""

from datetime import UTC, datetime, time, timedelta
from decimal import Decimal

from ..errors import ValidationFailed
from ..rules import ACTIVE_TRIP, fuel_efficiency, merged_hours, money, overdue_reasons, ratio


def period(ctx, date_from=None, date_to=None):
    date_to = date_to or ctx.today
    date_from = date_from or date_to - timedelta(days=29)
    if date_from > date_to or (date_to - date_from).days > 366:
        raise ValidationFailed("Use a period of 1 to 367 days.", {"date_from": ["Invalid range."]})
    start = datetime.combine(date_from, time.min, UTC)
    end = min(datetime.combine(date_to + timedelta(days=1), time.min, UTC), ctx.now)
    return date_from, date_to, start, max(end, start)


def _label(date_from, date_to):
    return {"date_from": date_from, "date_to": date_to}


def _fleet(ctx):
    return [v for v in ctx.store.select("vehicles") if v["status"] != "retired"]


def _hours(start, end):
    return Decimal(int((end - start).total_seconds())) / 3600


def _trip_intervals(ctx, vehicle_id):
    return [
        (t["actual_start"], t["actual_end"] or ctx.now)
        for t in ctx.store.select("trips", vehicle_id=vehicle_id, actual_start__isnull=False)
    ]


def _downtime_intervals(ctx, vehicle_id):
    return [
        (w["started_at"], w["completed_at"] or ctx.now)
        for w in ctx.store.select("work_orders", vehicle_id=vehicle_id, started_at__isnull=False)
        if w["status"] != "cancelled"
    ]


def utilization(ctx, date_from=None, date_to=None):
    """Utilization % = hours between actual departure and arrival / calendar hours in the period."""
    date_from, date_to, start, end = period(ctx, date_from, date_to)
    rows, total = [], Decimal(0)
    for vehicle in _fleet(ctx):
        used = merged_hours(_trip_intervals(ctx, vehicle["id"]), start, end)
        total += used
        rows.append(
            {
                "vehicle_id": vehicle["id"],
                "registration_number": vehicle["registration_number"],
                "trip_hours": used,
                "utilization_pct": ratio(used, _hours(start, end)),
            }
        )
    rows.sort(key=lambda r: r["trip_hours"], reverse=True)
    return {
        **_label(date_from, date_to),
        "fleet_utilization_pct": ratio(total, _hours(start, end) * len(rows)),
        "vehicles": rows,
    }


def availability(ctx, date_from=None, date_to=None):
    """Availability % = 100 - downtime %. Downtime is time covered by started, non-cancelled work orders."""
    date_from, date_to, start, end = period(ctx, date_from, date_to)
    fleet, rows, total = _fleet(ctx), [], Decimal(0)
    counts = {}
    for vehicle in fleet:
        counts[vehicle["status"]] = counts.get(vehicle["status"], 0) + 1
        down = merged_hours(_downtime_intervals(ctx, vehicle["id"]), start, end)
        total += down
        pct = ratio(down, _hours(start, end))
        rows.append(
            {
                "vehicle_id": vehicle["id"],
                "registration_number": vehicle["registration_number"],
                "status": vehicle["status"],
                "downtime_hours": down,
                "availability_pct": None if pct is None else Decimal("100.0") - pct,
            }
        )
    pct = ratio(total, _hours(start, end) * len(fleet))
    return {
        **_label(date_from, date_to),
        "status_counts": counts,
        "downtime_hours": total,
        "fleet_availability_pct": None if pct is None else Decimal("100.0") - pct,
        "vehicles": rows,
    }


def _in_period(value, start, end):
    return value is not None and start <= value < end


def trip_performance(ctx, date_from=None, date_to=None):
    """Cohort: trips whose planned start falls in the period.

    completion % = completed / (completed + cancelled); delay % = ever-delayed or late completed / completed.
    """
    date_from, date_to, start, _ = period(ctx, date_from, date_to)
    end = datetime.combine(date_to + timedelta(days=1), time.min, UTC)
    trips = [t for t in ctx.store.select("trips") if _in_period(t["planned_start"], start, end)]
    counts = {}
    for trip in trips:
        counts[trip["status"]] = counts.get(trip["status"], 0) + 1
    done = [t for t in trips if t["status"] == "completed"]
    late = sum(1 for t in done if t["was_delayed"])
    return {
        **_label(date_from, date_to),
        "total_trips": len(trips),
        "status_counts": counts,
        "completion_rate_pct": ratio(len(done), len(done) + counts.get("cancelled", 0)),
        "delay_rate_pct": ratio(late, len(done)),
        "on_time_rate_pct": ratio(len(done) - late, len(done)),
    }


def delivery_performance(ctx, date_from=None, date_to=None):
    """Cohort: deliveries on trips planned in the period. Rates are over deliveries with an outcome."""
    date_from, date_to, start, _ = period(ctx, date_from, date_to)
    end = datetime.combine(date_to + timedelta(days=1), time.min, UTC)
    trip_ids = {t["id"] for t in ctx.store.select("trips") if _in_period(t["planned_start"], start, end)}
    rows = [d for d in ctx.store.select("deliveries") if d["trip_id"] in trip_ids]
    counts = {
        k: sum(1 for d in rows if d["status"] == k)
        for k in ("pending", "delivered", "partial", "failed", "cancelled")
    }
    closed = [d for d in rows if d["status"] in ("delivered", "partial", "failed")]
    on_time = sum(1 for d in closed if d["status"] == "delivered" and not d["is_delayed"])
    return {
        **_label(date_from, date_to),
        "total_deliveries": len(rows),
        "status_counts": counts,
        "success_rate_pct": ratio(counts["delivered"], len(closed)),
        "on_time_in_full_pct": ratio(on_time, len(closed)),
        "unit_fill_rate_pct": ratio(sum(d["delivered_quantity"] for d in closed), sum(d["quantity"] for d in closed)),
        "delayed_count": sum(1 for d in rows if d["is_delayed"]),
    }


def fuel_report(ctx, date_from=None, date_to=None):
    date_from, date_to, start, end = period(ctx, date_from, date_to)
    rows, litres, cost = [], Decimal(0), Decimal(0)
    for vehicle in ctx.store.select("vehicles"):
        records = [
            r
            for r in ctx.store.select("fuel_records", vehicle_id=vehicle["id"])
            if _in_period(r["filled_at"], start, end)
        ]
        if not records:
            continue
        used = sum((r["litres"] for r in records), Decimal(0))
        spent = sum((r["total_cost"] for r in records), Decimal(0))
        litres += used
        cost += spent
        rows.append(
            {
                "vehicle_id": vehicle["id"],
                "registration_number": vehicle["registration_number"],
                "litres": used,
                "cost": money(spent),
                **fuel_efficiency(records),
            }
        )
    return {
        **_label(date_from, date_to),
        "total_litres": litres,
        "total_cost": money(cost),
        "average_price_per_litre": ratio(cost, litres, "0.001", 1),
        "vehicles": rows,
    }


def maintenance_report(ctx, date_from=None, date_to=None):
    """Costs of work orders completed in the period; overdue schedules are as of now."""
    date_from, date_to, start, end = period(ctx, date_from, date_to)
    done = [w for w in ctx.store.select("work_orders", status="completed") if start <= w["completed_at"] <= end]
    by_kind, by_vehicle = {}, {}
    for order in done:
        by_kind[order["kind"]] = by_kind.get(order["kind"], Decimal(0)) + order["cost"]
        by_vehicle[order["vehicle_id"]] = by_vehicle.get(order["vehicle_id"], Decimal(0)) + order["cost"]
    overdue = sum(
        1
        for s in ctx.store.select("maintenance_schedules", is_active=True)
        if overdue_reasons(s, ctx.store.get("vehicles", s["vehicle_id"])["odometer_km"], ctx.today)
    )
    return {
        **_label(date_from, date_to),
        "completed_work_orders": len(done),
        "total_cost": money(sum(by_kind.values(), Decimal(0))),
        "cost_by_kind": by_kind,
        "cost_by_vehicle": [
            {"vehicle_id": k, "cost": v} for k, v in sorted(by_vehicle.items(), key=lambda kv: kv[1], reverse=True)
        ],
        "overdue_schedules": overdue,
    }


def driver_summary(ctx, date_from=None, date_to=None):
    date_from, date_to, start, _ = period(ctx, date_from, date_to)
    end = datetime.combine(date_to + timedelta(days=1), time.min, UTC)
    rows = []
    for driver in ctx.store.select("drivers"):
        trips = [
            t for t in ctx.store.select("trips", driver_id=driver["id"]) if _in_period(t["planned_start"], start, end)
        ]
        done = [t for t in trips if t["status"] == "completed"]
        rows.append(
            {
                "driver_id": driver["id"],
                "full_name": driver["full_name"],
                "trips": len(trips),
                "completed": len(done),
                "on_time_rate_pct": ratio(sum(1 for t in done if not t["was_delayed"]), len(done)),
                "distance_km": sum((t["end_odometer_km"] - t["start_odometer_km"] for t in done), Decimal(0)),
                "incidents": sum(
                    1
                    for i in ctx.store.select("incidents", driver_id=driver["id"])
                    if _in_period(i["occurred_at"], start, end)
                ),
            }
        )
    rows.sort(key=lambda r: (r["completed"], r["distance_km"]), reverse=True)
    return {**_label(date_from, date_to), "drivers": rows}


def dashboard(ctx):
    vehicles = _fleet(ctx)
    counts = {}
    for vehicle in vehicles:
        counts[vehicle["status"]] = counts.get(vehicle["status"], 0) + 1
    return {
        "vehicles_total": len(vehicles),
        "vehicle_status_counts": counts,
        "active_trips": len(ctx.store.select("trips", status__in=ACTIVE_TRIP)),
        "scheduled_trips": len(ctx.store.select("trips", status="scheduled")),
        "delayed_trips": len(ctx.store.select("trips", status="delayed")),
        "pending_deliveries": len(ctx.store.select("deliveries", status="pending")),
        "open_incidents": len(ctx.store.select("incidents", status__in=("open", "investigating"))),
        "open_work_orders": len(ctx.store.select("work_orders", status__in=("open", "in_progress"))),
        "open_alerts": len(ctx.store.select("alerts", status__in=("active", "acknowledged"))),
    }
