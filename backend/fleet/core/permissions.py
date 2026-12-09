"""Role to permission matrix. Enforced by the route dispatcher and re-checked for ownership in services."""

from .errors import Forbidden

ADMIN = "administrator"
FM = "fleet_manager"
DISP = "dispatcher"
DRV = "driver"
MM = "maintenance_manager"
ANALYST = "operations_analyst"
ROLES = (ADMIN, FM, DISP, DRV, MM, ANALYST)

_MATRIX = {
    "users.manage": (),
    "users.lookup": (FM, DISP, MM),
    "vehicles.read": (FM, DISP, MM, ANALYST),
    "vehicles.write": (FM,),
    "vehicles.status": (FM, MM),
    "drivers.read": (FM, DISP, ANALYST),
    "drivers.write": (FM,),
    "trips.read": (FM, DISP, DRV, ANALYST),
    "trips.plan": (FM, DISP),
    "trips.progress": (DISP, DRV),
    "deliveries.read": (FM, DISP, DRV, ANALYST),
    "deliveries.manage": (FM, DISP),
    "deliveries.record": (DISP, DRV),
    "maintenance.read": (FM, DISP, MM, ANALYST),
    "maintenance.write": (MM,),
    "defects.read": (FM, DISP, MM, DRV, ANALYST),
    "defects.report": (FM, MM, DRV),
    "fuel.read": (FM, DRV, ANALYST),
    "fuel.write": (FM, DRV),
    "expenses.read": (FM, DISP, DRV, ANALYST),
    "expenses.write": (FM, DISP, DRV),
    "incidents.read": (FM, DISP, DRV, MM, ANALYST),
    "incidents.report": (FM, DISP, DRV, MM),
    "incidents.manage": (FM, DISP, MM),
    "actions.complete": (FM, DISP, DRV, MM, ANALYST),
    "alerts.read": (FM, DISP, MM, ANALYST),
    "alerts.manage": (FM, DISP, MM),
    "analytics.fleet": (FM, ANALYST),
    "analytics.operations": (FM, DISP, ANALYST),
    "analytics.maintenance": (FM, MM, ANALYST),
}

# The administrator holds every permission.
PERMISSIONS = {name: frozenset((ADMIN, *roles)) for name, roles in _MATRIX.items()}


def has(role, permission):
    return role in PERMISSIONS[permission]


def require(actor, permission):
    if not has(actor["role"], permission):
        raise Forbidden(f"Role '{actor['role']}' lacks permission '{permission}'.")


def permissions_for(role):
    return sorted(name for name, roles in PERMISSIONS.items() if role in roles)
