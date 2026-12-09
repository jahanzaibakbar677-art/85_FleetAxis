import ast
from datetime import UTC, datetime, timedelta
from decimal import Decimal as D
from pathlib import Path

import pytest

from fleet.api.routes import execute, match
from fleet.core import security
from fleet.core.services import Context, auth
from fleet.core.store import MemoryStore

NOW = datetime(2026, 12, 4, 9, 0, tzinfo=UTC)
PASSWORD = "Test-pass-2026"
SERIALIZERS = Path(__file__).resolve().parents[1] / "fleet" / "api" / "serializers.py"


def serializer_fields():
    """Reads field names and required flags from the DRF serializer source without importing DRF."""
    classes = {}
    for node in ast.parse(SERIALIZERS.read_text()).body:
        if not isinstance(node, ast.ClassDef):
            continue
        fields = {}
        for base in node.bases:
            fields.update(classes.get(getattr(base, "id", ""), {}))
        for item in node.body:
            if isinstance(item, ast.Assign) and isinstance(item.value, ast.Call):
                call = item.value
                name = getattr(call.func, "id", getattr(call.func, "attr", ""))
                required = not any(k.arg == "required" and k.value.value is False for k in call.keywords)
                fields[item.targets[0].id] = required and name != "optional_text"
        classes[node.name] = fields
    return classes


FIELDS = serializer_fields()


@pytest.fixture(autouse=True)
def fast_hashing(monkeypatch):
    original = security.hash_password
    monkeypatch.setattr(
        "fleet.core.services.auth.hash_password",
        lambda password, salt=None, iterations=1000: original(password, salt, iterations),
    )


class World:
    def __init__(self):
        self.store = MemoryStore()
        self.now = NOW
        self.tokens = security.Tokens("k" * 40)
        self.users = {}
        for role in (
            "administrator",
            "fleet_manager",
            "dispatcher",
            "driver",
            "maintenance_manager",
            "operations_analyst",
        ):
            self.users[role] = auth.create_user(
                self.ctx(), email=f"{role}@example.test", full_name=role, password=PASSWORD, role=role, is_active=True
            )

    def ctx(self, role=None):
        actor = None
        if role:
            actor = self.store.get("users", self.users[role]["id"])
        return Context(store=self.store, now=self.now, actor=actor, tokens=self.tokens)

    def call(self, role, method, path, data=None, query=None):
        """Runs a request through the real route table, checking the payload against the serializer."""
        route, params = match(method, path)
        if route.serializer:
            fields = FIELDS[route.serializer]
            assert set(data or {}) <= set(fields), f"{route.serializer}: unknown {set(data) - set(fields)}"
            if not route.partial:
                missing = {k for k, req in fields.items() if req} - set(data or {})
                assert not missing, f"{route.serializer}: missing {missing}"
        return execute(route, self.ctx(role), params, data, query)[1]

    def vehicle(self, reg="TT-001", kind="rigid_truck", capacity="5000"):
        return self.call(
            "fleet_manager",
            "POST",
            "vehicles",
            {
                "registration_number": reg,
                "vehicle_type": kind,
                "make": "Make",
                "model": "M",
                "year": 2022,
                "capacity_kg": D(capacity),
                "odometer_km": D("1000"),
                "acquisition_date": (NOW - timedelta(days=100)).date(),
                "acquisition_cost": D("50000"),
            },
        )

    def driver(self, code="E1", cls="C", expiry_days=365, user=None):
        return self.call(
            "fleet_manager",
            "POST",
            "drivers",
            {
                "employee_code": code,
                "full_name": f"Driver {code}",
                "phone": "+1-555-0100",
                "license_number": f"L-{code}",
                "license_class": cls,
                "user_id": user,
                "license_expiry": (NOW + timedelta(days=expiry_days)).date(),
            },
        )

    def trip(self, vehicle, driver, ref="T-1", start=1, hours=5):
        begin = self.now + timedelta(hours=start)
        return self.call(
            "dispatcher",
            "POST",
            "trips",
            {
                "reference": ref,
                "origin": "A",
                "destination": "B",
                "planned_start": begin,
                "planned_end": begin + timedelta(hours=hours),
                "planned_distance_km": D("100"),
                "vehicle_id": vehicle["id"],
                "driver_id": driver["id"],
            },
        )

    def delivery(self, trip, ref="D-1", quantity=10, weight="100"):
        return self.call(
            "dispatcher",
            "POST",
            "deliveries",
            {
                "trip_id": trip["id"],
                "reference": ref,
                "recipient_name": "R",
                "recipient_contact": "c",
                "address": "addr",
                "quantity": quantity,
                "weight_kg": D(weight),
            },
        )

    def act(self, trip, action, data=None, role="dispatcher"):
        return self.call(role, "POST", f"trips/{trip['id']}/{action}", data)

    def on_road(self, **kw):
        vehicle, driver = self.vehicle(), self.driver(user=self.users["driver"]["id"])
        trip = self.trip(vehicle, driver, **kw)
        delivery = self.delivery(trip)
        for action in ("schedule", "dispatch", "start"):
            trip = self.act(trip, action)
        return vehicle, driver, trip, delivery


@pytest.fixture
def world():
    return World()


PROOF = {"received_by": "Clerk", "method": "signature", "file_reference": "pod/1.png"}
