import inspect
from datetime import timedelta

import pytest
from conftest import FIELDS, PASSWORD

from fleet.api.routes import PUBLIC, ROUTES
from fleet.core.errors import Conflict, Forbidden, NotFound, RuleViolation, Unauthenticated, ValidationFailed
from fleet.core.permissions import PERMISSIONS, ROLES
from fleet.core.security import Tokens, hash_password, verify_password
from fleet.core.services import auth


def login(world, role="dispatcher", password=PASSWORD):
    return world.call(None, "POST", "auth/login", {"email": f"{role}@example.test", "password": password})


def test_password_hash_is_salted_django_format():
    first, second = hash_password("abc12345678", iterations=1000), hash_password("abc12345678", iterations=1000)
    assert first != second and first.startswith("pbkdf2_sha256$1000$")
    assert verify_password("abc12345678", first) and not verify_password("wrong", first)
    assert not verify_password("x", "garbage")


def test_login_returns_tokens_and_hides_private_fields(world):
    result = login(world)
    assert result["token_type"] == "Bearer" and "password_hash" not in result["user"]
    assert auth.authenticate_access(world.ctx(), result["access"])["role"] == "dispatcher"


def test_refresh_token_is_not_an_access_token(world):
    with pytest.raises(Unauthenticated):
        auth.authenticate_access(world.ctx(), login(world)["refresh"])


def test_foreign_signature_and_expired_token_rejected(world):
    forged, _ = Tokens("z" * 40).issue(world.users["administrator"], "access", world.now)
    old, _ = world.tokens.issue(world.users["administrator"], "access", world.now - timedelta(days=3000))
    for token in (forged, old, "not-a-token"):
        with pytest.raises(Unauthenticated):
            auth.authenticate_access(world.ctx(), token)


def test_short_secret_refused():
    with pytest.raises(ValueError):
        Tokens("short")


def test_lockout_after_repeated_failures(world):
    for _ in range(5):
        with pytest.raises(Unauthenticated):
            login(world, password="Wrong-pass-1")
    with pytest.raises(Unauthenticated):
        login(world)
    world.now += timedelta(minutes=16)
    assert login(world)["access"]


def test_refresh_rotates_and_reuse_revokes_all_sessions(world):
    first = login(world)
    second = world.call(None, "POST", "auth/refresh", {"refresh": first["refresh"]})
    with pytest.raises(Unauthenticated) as error:
        world.call(None, "POST", "auth/refresh", {"refresh": first["refresh"]})
    assert error.value.code == "token_reused"
    for token in (second["access"], first["access"]):
        with pytest.raises(Unauthenticated):
            auth.authenticate_access(world.ctx(), token)
    with pytest.raises(Unauthenticated):
        world.call(None, "POST", "auth/refresh", {"refresh": second["refresh"]})


def test_logout_and_password_change(world):
    session = login(world)
    world.call("dispatcher", "POST", "auth/logout", {"refresh": session["refresh"]})
    session = login(world)
    world.call(
        "dispatcher", "POST", "auth/me/password", {"current_password": PASSWORD, "new_password": "Another-pass-77"}
    )
    with pytest.raises(Unauthenticated):
        auth.authenticate_access(world.ctx(), session["access"])
    assert login(world, password="Another-pass-77")


def test_self_registration_is_inactive_driver(world):
    user = world.call(
        None, "POST", "auth/register", {"email": "New@Example.test", "full_name": "New", "password": "Strong-pass-1"}
    )
    assert user["role"] == "driver" and user["is_active"] is False and user["email"] == "new@example.test"
    with pytest.raises(Unauthenticated) as error:
        world.call(None, "POST", "auth/login", {"email": "new@example.test", "password": "Strong-pass-1"})
    assert error.value.code == "account_inactive"


@pytest.mark.parametrize("password", ["short1", "allletterslong", "1234567890123"])
def test_weak_passwords(world, password):
    with pytest.raises(ValidationFailed):
        world.call(None, "POST", "auth/register", {"email": "w@example.test", "full_name": "W", "password": password})


def test_duplicate_email(world):
    with pytest.raises(Conflict):
        world.call(
            None,
            "POST",
            "auth/register",
            {"email": "DRIVER@example.test", "full_name": "x", "password": "Strong-pass-1"},
        )


def test_admin_cannot_demote_self(world):
    with pytest.raises(RuleViolation):
        world.call("administrator", "PATCH", f"users/{world.users['administrator']['id']}", {"is_active": False})


def test_role_change_revokes_sessions(world):
    session = login(world)
    world.call("administrator", "PATCH", f"users/{world.users['dispatcher']['id']}", {"role": "operations_analyst"})
    with pytest.raises(Unauthenticated):
        auth.authenticate_access(world.ctx(), session["access"])


def test_every_route_is_declared_consistently():
    seen = set()
    for route in ROUTES:
        assert route.permission in (PUBLIC, "authenticated") or route.permission in PERMISSIONS, route.path
        assert route.serializer is None or route.serializer in FIELDS, route.serializer
        assert (route.method, route.path) not in seen
        seen.add((route.method, route.path))


def test_only_expected_routes_are_public():
    assert {r.path for r in ROUTES if r.permission == PUBLIC} == {
        "health",
        "auth/register",
        "auth/login",
        "auth/refresh",
    }


def test_anonymous_is_rejected_everywhere_private(world):
    for route in (r for r in ROUTES if r.permission != PUBLIC):
        with pytest.raises(Unauthenticated):
            world.call(None, route.method, route.path.replace("<int:pk>", "1"), _filler(route))


def _filler(route):
    return {name: None for name, required in FIELDS.get(route.serializer, {}).items() if required}


def test_roles_without_permission_are_forbidden_on_every_route(world):
    checked = 0
    for route in (r for r in ROUTES if r.permission in PERMISSIONS):
        for role in ROLES:
            if role in PERMISSIONS[route.permission]:
                continue
            with pytest.raises(Forbidden):
                world.call(role, route.method, route.path.replace("<int:pk>", "1"), _filler(route))
            checked += 1
    assert checked > 150


def test_analyst_is_read_only():
    writes = {r.permission for r in ROUTES if r.method != "GET" and r.permission in PERMISSIONS}
    assert [p for p in writes if "operations_analyst" in PERMISSIONS[p]] == ["actions.complete"]


def test_driver_sees_only_own_trips_and_deliveries(world):
    vehicle, driver, trip, delivery = world.on_road()
    other = world.trip(world.vehicle("TT-002"), world.driver("E2"), ref="T-2")
    hidden = world.delivery(other, "D-2")
    assert [t["id"] for t in world.call("driver", "GET", "trips")["results"]] == [trip["id"]]
    assert world.call("driver", "GET", "deliveries")["count"] == 1
    assert (
        world.call("driver", "GET", "trips", query={"driver_id": str(other["driver_id"])})["results"][0]["id"]
        == trip["id"]
    )
    for path in (f"trips/{other['id']}", f"deliveries/{hidden['id']}"):
        with pytest.raises(NotFound):
            world.call("driver", "GET", path)


def test_driver_without_profile_sees_nothing(world):
    world.trip(world.vehicle(), world.driver())
    assert world.call("driver", "GET", "trips")["count"] == 0
    with pytest.raises(Forbidden):
        world.call(
            "driver",
            "POST",
            "fuel",
            {
                "vehicle_id": 1,
                "filled_at": world.now,
                "litres": 1,
                "total_cost": 1,
                "odometer_km": 1001,
                "is_full_tank": True,
                "station": "s",
                "receipt_reference": "r",
            },
        )


def test_every_serializer_field_is_accepted_by_its_service_function():
    """Catches a field that would pass DRF validation and then crash the service with a TypeError."""
    checked = 0
    for route in (r for r in ROUTES if r.serializer):
        function = route.handler.__closure__[0].cell_contents
        parameters = inspect.signature(function).parameters
        if any(p.kind is p.VAR_KEYWORD for p in parameters.values()):
            continue
        assert set(FIELDS[route.serializer]) <= set(parameters), route.path
        required = {n for n, p in parameters.items() if p.kind is p.KEYWORD_ONLY and p.default is p.empty}
        assert required <= {n for n, needed in FIELDS[route.serializer].items() if needed}, route.path
        checked += 1
    assert checked > 15
