"""The API contract: one table of routes shared by the Django views and the framework-independent tests.

A handler receives (ctx, path_params, validated_body, query_params) and returns a plain value.
"""

import re
from dataclasses import dataclass

from ..core.errors import NotFound, Unauthenticated
from ..core.permissions import permissions_for, require
from ..core.services import analytics as an
from ..core.services import auth, fleet, must_get, own_driver, trips
from ..core.services import operations as ops
from .listing import listing, parse_params
from .present import present

PUBLIC = "public"
AUTHENTICATED = "authenticated"


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    permission: str
    handler: object
    serializer: str | None = None
    status: int = 200
    atomic: bool = True
    partial: bool = False


def authorize(route, actor):
    if route.permission == PUBLIC:
        return
    if actor is None:
        raise Unauthenticated("Authentication credentials were not provided.")
    if route.permission != AUTHENTICATED:
        require(actor, route.permission)


def execute(route, ctx, params=None, data=None, query=None):
    authorize(route, ctx.actor)
    args = (ctx, params or {}, dict(data or {}), dict(query or {}))
    if route.atomic and route.method != "GET":
        with ctx.store.atomic():
            result = route.handler(*args)
    else:
        result = route.handler(*args)
    return route.status, None if result is None else present(result)


def match(method, path):
    """Resolves a concrete path such as 'trips/4/dispatch' (used by tests and tooling)."""
    for route in ROUTES:
        pattern = re.sub(r"<int:(\w+)>", r"(?P<\1>\\d+)", route.path)
        found = re.fullmatch(pattern, path)
        if found and route.method == method:
            return route, {k: int(v) for k, v in found.groupdict().items()}
    raise NotFound("No such endpoint.")


# --- handlers -----------------------------------------------------------------


def _body(fn):
    return lambda ctx, p, d, q: fn(ctx, **d)


def _action(fn):
    return lambda ctx, p, d, q: fn(ctx, p["pk"], **d)


def _get(table, label, view=None):
    def handler(ctx, p, d, q):
        row = must_get(ctx, table, p["pk"], label)
        return view(ctx, row) if view else row

    return handler


def _me(ctx, p, d, q):
    return {**ctx.actor, "permissions": permissions_for(ctx.actor["role"])}


def _my_driver(ctx, p, d, q):
    rows = ctx.store.select("drivers", user_id=ctx.actor["id"])
    if not rows:
        raise NotFound("No driver profile is linked to this account.")
    return fleet.driver_view(ctx, rows[0])


def _assignees(ctx, p, d, q):
    users = ctx.store.select("users", is_active=True)
    return [{k: u[k] for k in ("id", "full_name", "role")} for u in sorted(users, key=lambda u: u["full_name"])]


def _trip_detail(ctx, p, d, q):
    trip = trips.get_trip(ctx, p["pk"])
    events = sorted(ctx.store.select("trip_events", trip_id=trip["id"]), key=lambda e: e["id"])
    deliveries = sorted(ctx.store.select("deliveries", trip_id=trip["id"]), key=lambda e: e["id"])
    return {**trip, "load_kg": trips.load_kg(ctx, trip["id"]), "deliveries": deliveries, "history": events}


def _readiness(ctx, p, d, q):
    trip = trips.get_trip(ctx, p["pk"])
    for_dispatch = trip["status"] in ("draft", "scheduled")
    found = trips.blockers(ctx, trip, for_dispatch=True) if for_dispatch else []
    return {
        "trip_id": trip["id"],
        "status": trip["status"],
        "applicable": for_dispatch,
        "ready": for_dispatch and not found,
        "blockers": found,
    }


def _options(ctx, p, d, q):
    """Every vehicle and driver with the reasons (if any) they cannot be scheduled on this trip."""
    trip = trips.get_trip(ctx, p["pk"])
    out = {"vehicles": [], "drivers": []}
    for vehicle in ctx.store.select("vehicles", status__in=("available", "on_trip", "in_maintenance")):
        found = [
            b
            for b in trips.blockers(ctx, {**trip, "vehicle_id": vehicle["id"], "driver_id": None}, False)
            if b["code"] != "driver_missing"
        ]
        out["vehicles"].append(
            {
                "id": vehicle["id"],
                "registration_number": vehicle["registration_number"],
                "eligible": not found,
                "blockers": found,
            }
        )
    for driver in ctx.store.select("drivers", employment_status="active"):
        candidate = {**trip, "driver_id": driver["id"]}
        found = [
            b
            for b in trips.blockers(ctx, candidate, False)
            if b["code"].startswith(("driver_", "license_")) and b["code"] != "driver_missing"
        ]
        out["drivers"].append(
            {"id": driver["id"], "full_name": driver["full_name"], "eligible": not found, "blockers": found}
        )
    return out


def _delivery_detail(ctx, p, d, q):
    delivery = trips.get_delivery(ctx, p["pk"])
    proofs = ctx.store.select("delivery_proofs", delivery_id=delivery["id"])
    events = sorted(ctx.store.select("delivery_events", delivery_id=delivery["id"]), key=lambda e: e["id"])
    return {**delivery, "proof": proofs[0] if proofs else None, "history": events}


def _incident_detail(ctx, p, d, q):
    incident = ops.get_incident(ctx, p["pk"])
    actions = sorted(ctx.store.select("incident_actions", incident_id=incident["id"]), key=lambda a: a["id"])
    return {**incident, "actions": actions}


def _vehicle_history(ctx, p, d, q):
    must_get(ctx, "vehicles", p["pk"], "Vehicle")
    return sorted(ctx.store.select("vehicle_status_history", vehicle_id=p["pk"]), key=lambda h: h["id"])


def _report(fn):
    def handler(ctx, p, d, q):
        return fn(ctx, **parse_params(q, {"date_from": ("date_from", "date"), "date_to": ("date_to", "date")}))

    return handler


# --- driver scoping for lists -------------------------------------------------


def _own(field):
    def scope(ctx, params):
        mine = own_driver(ctx)
        return {} if mine is None else {field: mine["id"]}

    return scope


def _own_trips(ctx, params):
    mine = own_driver(ctx)
    if mine is None:
        return {}
    return {"trip_id__in": [t["id"] for t in ctx.store.select("trips", driver_id=mine["id"])]}


def _own_defects(ctx, params):
    return {"reported_by_id": ctx.actor["id"]} if ctx.actor["role"] == "driver" else {}


def _own_incidents(ctx, params):
    if ctx.actor["role"] != "driver":
        return {}
    return {"id__in": ops.visible_incident_ids(ctx, ctx.store.select("incidents"))}


def _eq(*names, kind="str"):
    return {n: (n, kind) for n in names}


def _ids(*names):
    return _eq(*names, kind="int")


ROUTES = [
    Route("GET", "health", PUBLIC, lambda *a: {"status": "ok"}),
    # authentication and users
    Route("POST", "auth/register", PUBLIC, _body(auth.register), "Register", 201),
    Route("POST", "auth/login", PUBLIC, _body(auth.login), "Login", atomic=False),
    Route("POST", "auth/refresh", PUBLIC, _body(auth.refresh), "Refresh", atomic=False),
    Route("POST", "auth/logout", AUTHENTICATED, _body(auth.logout), "Refresh", 204),
    Route("GET", "auth/me", AUTHENTICATED, _me),
    Route("PATCH", "auth/me", AUTHENTICATED, _body(auth.update_profile), "Profile"),
    Route("POST", "auth/me/password", AUTHENTICATED, _body(auth.change_password), "PasswordChange", 204),
    Route("GET", "auth/me/driver", AUTHENTICATED, _my_driver),
    Route(
        "GET",
        "users",
        "users.manage",
        listing(
            "users",
            filters={**_eq("role"), **_eq("is_active", kind="bool")},
            search=("email", "full_name"),
            ordering=("email", "full_name", "created_at"),
        ),
    ),
    Route("POST", "users", "users.manage", _body(auth.create_user), "UserCreate", 201),
    Route("GET", "users/assignees", "users.lookup", _assignees),
    Route("GET", "users/<int:pk>", "users.manage", _get("users", "User")),
    Route("PATCH", "users/<int:pk>", "users.manage", _action(auth.update_user), "UserUpdate", partial=True),
    # fleet
    Route(
        "GET",
        "vehicles",
        "vehicles.read",
        listing(
            "vehicles",
            filters=_eq("status", "vehicle_type"),
            search=("registration_number", "make", "model"),
            ordering=("registration_number", "odometer_km", "capacity_kg", "acquisition_date"),
        ),
    ),
    Route("POST", "vehicles", "vehicles.write", _body(fleet.create_vehicle), "Vehicle", 201),
    Route("GET", "vehicles/<int:pk>", "vehicles.read", _get("vehicles", "Vehicle")),
    Route(
        "PATCH", "vehicles/<int:pk>", "vehicles.write", _action(fleet.update_vehicle), "VehicleUpdate", partial=True
    ),
    Route(
        "POST", "vehicles/<int:pk>/status", "vehicles.status", _action(fleet.change_vehicle_status), "VehicleStatus"
    ),
    Route("GET", "vehicles/<int:pk>/history", "vehicles.read", _vehicle_history),
    Route(
        "GET",
        "vehicles/<int:pk>/fuel-efficiency",
        "vehicles.read",
        lambda ctx, p, d, q: ops.vehicle_efficiency(ctx, p["pk"]),
    ),
    # drivers
    Route(
        "GET",
        "drivers",
        "drivers.read",
        listing(
            "drivers",
            filters={
                **_eq("employment_status", "license_class"),
                "license_expires_before": ("license_expiry__lt", "date"),
            },
            search=("full_name", "employee_code", "license_number"),
            ordering=("full_name", "license_expiry"),
            view=fleet.driver_view,
        ),
    ),
    Route("POST", "drivers", "drivers.write", _body(fleet.create_driver), "Driver", 201),
    Route("GET", "drivers/<int:pk>", "drivers.read", _get("drivers", "Driver", fleet.driver_view)),
    Route("PATCH", "drivers/<int:pk>", "drivers.write", _action(fleet.update_driver), "DriverUpdate", partial=True),
    # trips
    Route(
        "GET",
        "trips",
        "trips.read",
        listing(
            "trips",
            filters={
                **_eq("status"),
                **_ids("vehicle_id", "driver_id"),
                "start_from": ("planned_start__gte", "day_start"),
                "start_to": ("planned_start__lt", "day_end"),
            },
            search=("reference", "origin", "destination"),
            ordering=("planned_start", "reference", "status"),
            scope=_own("driver_id"),
        ),
    ),
    Route("POST", "trips", "trips.plan", _body(trips.create_trip), "Trip", 201),
    Route("GET", "trips/<int:pk>", "trips.read", _trip_detail),
    Route("PATCH", "trips/<int:pk>", "trips.plan", _action(trips.update_trip), "TripUpdate", partial=True),
    Route("GET", "trips/<int:pk>/readiness", "trips.read", _readiness),
    Route("GET", "trips/<int:pk>/assignment-options", "trips.plan", _options),
    Route("POST", "trips/<int:pk>/schedule", "trips.plan", _action(trips.schedule), "Note"),
    Route("POST", "trips/<int:pk>/unschedule", "trips.plan", _action(trips.unschedule), "Note"),
    Route("POST", "trips/<int:pk>/dispatch", "trips.plan", _action(trips.dispatch), "Note"),
    Route("POST", "trips/<int:pk>/start", "trips.progress", _action(trips.start), "Note"),
    Route("POST", "trips/<int:pk>/delay", "trips.progress", _action(trips.delay), "Delay"),
    Route("POST", "trips/<int:pk>/resume", "trips.progress", _action(trips.resume), "Note"),
    Route("POST", "trips/<int:pk>/complete", "trips.progress", _action(trips.complete), "Complete"),
    Route("POST", "trips/<int:pk>/cancel", "trips.plan", _action(trips.cancel), "Reason"),
    Route("GET", "trips/<int:pk>/costs", "expenses.read", lambda ctx, p, d, q: ops.trip_costs(ctx, p["pk"])),
    # deliveries
    Route(
        "GET",
        "deliveries",
        "deliveries.read",
        listing(
            "deliveries",
            filters={**_eq("status"), **_ids("trip_id"), **_eq("is_delayed", kind="bool")},
            search=("reference", "recipient_name", "address"),
            ordering=("reference", "delivered_at", "created_at"),
            scope=_own_trips,
        ),
    ),
    Route("POST", "deliveries", "deliveries.manage", _body(trips.create_delivery), "Delivery", 201),
    Route("GET", "deliveries/<int:pk>", "deliveries.read", _delivery_detail),
    Route("POST", "deliveries/<int:pk>/outcome", "deliveries.record", _action(trips.record_outcome), "Outcome"),
    Route("POST", "deliveries/<int:pk>/delay", "deliveries.record", _action(trips.flag_delayed), "Reason"),
    Route(
        "POST",
        "deliveries/<int:pk>/cancel",
        "deliveries.manage",
        lambda ctx, p, d, q: trips.remove_delivery(ctx, p["pk"]),
    ),
    Route("POST", "deliveries/<int:pk>/redeliver", "deliveries.manage", _action(trips.redeliver), "Redeliver", 201),
    # maintenance
    Route(
        "GET",
        "maintenance/schedules",
        "maintenance.read",
        listing(
            "maintenance_schedules",
            filters={**_ids("vehicle_id"), **_eq("is_active", kind="bool")},
            search=("name",),
            ordering=("next_due_date", "name"),
            view=ops.schedule_view,
        ),
    ),
    Route("POST", "maintenance/schedules", "maintenance.write", _body(ops.create_schedule), "Schedule", 201),
    Route(
        "PATCH",
        "maintenance/schedules/<int:pk>",
        "maintenance.write",
        _action(ops.update_schedule),
        "ScheduleUpdate",
        partial=True,
    ),
    Route(
        "GET",
        "maintenance/work-orders",
        "maintenance.read",
        listing(
            "work_orders",
            filters={**_eq("status", "kind"), **_ids("vehicle_id")},
            search=("description",),
            ordering=("scheduled_for", "cost", "created_at"),
        ),
    ),
    Route("POST", "maintenance/work-orders", "maintenance.write", _body(ops.create_work_order), "WorkOrder", 201),
    Route("GET", "maintenance/work-orders/<int:pk>", "maintenance.read", _get("work_orders", "Work order")),
    Route(
        "POST",
        "maintenance/work-orders/<int:pk>/start",
        "maintenance.write",
        lambda ctx, p, d, q: ops.start_work_order(ctx, p["pk"]),
    ),
    Route(
        "POST",
        "maintenance/work-orders/<int:pk>/complete",
        "maintenance.write",
        _action(ops.complete_work_order),
        "WorkOrderComplete",
    ),
    Route(
        "POST",
        "maintenance/work-orders/<int:pk>/cancel",
        "maintenance.write",
        _action(ops.cancel_work_order),
        "Reason",
    ),
    Route(
        "GET",
        "defects",
        "defects.read",
        listing(
            "defects",
            filters={**_eq("status", "severity"), **_ids("vehicle_id")},
            search=("description",),
            ordering=("created_at",),
            scope=_own_defects,
        ),
    ),
    Route("POST", "defects", "defects.report", _body(ops.report_defect), "Defect", 201),
    Route(
        "POST", "defects/<int:pk>/dismiss", "maintenance.write", lambda ctx, p, d, q: ops.dismiss_defect(ctx, p["pk"])
    ),
    # fuel and expenses
    Route(
        "GET",
        "fuel",
        "fuel.read",
        listing(
            "fuel_records",
            filters=_ids("vehicle_id", "trip_id", "driver_id"),
            search=("station", "receipt_reference"),
            ordering=("filled_at", "total_cost", "odometer_km"),
            scope=_own("driver_id"),
        ),
    ),
    Route("POST", "fuel", "fuel.write", _body(ops.record_fuel), "Fuel", 201),
    Route(
        "GET",
        "expenses",
        "expenses.read",
        listing(
            "trip_expenses",
            filters={**_ids("trip_id"), **_eq("category")},
            search=("description",),
            ordering=("incurred_at", "amount"),
            scope=_own_trips,
        ),
    ),
    Route("POST", "expenses", "expenses.write", _body(ops.add_expense), "Expense", 201),
    # incidents and alerts
    Route(
        "GET",
        "incidents",
        "incidents.read",
        listing(
            "incidents",
            filters={**_eq("status", "severity", "kind"), **_ids("vehicle_id", "driver_id", "trip_id")},
            search=("reference", "description"),
            ordering=("occurred_at",),
            scope=_own_incidents,
        ),
    ),
    Route("POST", "incidents", "incidents.report", _body(ops.report_incident), "Incident", 201),
    Route("GET", "incidents/<int:pk>", "incidents.read", _incident_detail),
    Route("POST", "incidents/<int:pk>/status", "incidents.manage", _action(ops.move_incident), "IncidentStatus"),
    Route("POST", "incidents/<int:pk>/actions", "incidents.manage", _action(ops.add_action), "Action", 201),
    Route(
        "GET",
        "actions/mine",
        "actions.complete",
        listing(
            "incident_actions",
            filters=_eq("status"),
            ordering=("due_date",),
            scope=lambda ctx, p: {"assignee_id": ctx.actor["id"]},
        ),
    ),
    Route("POST", "actions/<int:pk>/complete", "actions.complete", _action(ops.complete_action), "ActionComplete"),
    Route(
        "GET",
        "alerts",
        "alerts.read",
        listing(
            "alerts",
            filters=_eq("status", "kind", "severity", "entity_type"),
            search=("message",),
            ordering=("created_at",),
        ),
    ),
    Route("POST", "alerts/refresh", "alerts.manage", lambda ctx, p, d, q: ops.refresh_alerts(ctx)),
    Route(
        "POST",
        "alerts/<int:pk>/acknowledge",
        "alerts.manage",
        lambda ctx, p, d, q: ops.acknowledge_alert(ctx, p["pk"]),
    ),
    # analytics
    Route("GET", "analytics/dashboard", "analytics.operations", lambda ctx, p, d, q: an.dashboard(ctx)),
    Route("GET", "analytics/fleet-utilization", "analytics.fleet", _report(an.utilization)),
    Route("GET", "analytics/availability", "analytics.fleet", _report(an.availability)),
    Route("GET", "analytics/trips", "analytics.operations", _report(an.trip_performance)),
    Route("GET", "analytics/deliveries", "analytics.operations", _report(an.delivery_performance)),
    Route("GET", "analytics/fuel", "analytics.fleet", _report(an.fuel_report)),
    Route("GET", "analytics/maintenance", "analytics.maintenance", _report(an.maintenance_report)),
    Route("GET", "analytics/drivers", "analytics.operations", _report(an.driver_summary)),
]
