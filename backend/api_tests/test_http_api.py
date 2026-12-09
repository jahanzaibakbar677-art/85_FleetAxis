"""HTTP-level tests of the Django/DRF layer.

Require Django, DRF, psycopg and a PostgreSQL server:  python manage.py test api_tests
NOT RUN in the build environment, where Django and DRF were not installed.
"""

from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APITestCase

from fleet.core.services import Context
from fleet.core.services.auth import create_user
from fleet.runtime import store

PASSWORD = "Http-test-pass-1"


class HttpApiTests(APITestCase):
    def setUp(self):
        cache.clear()
        for role in ("administrator", "dispatcher", "operations_analyst"):
            create_user(
                Context(store=store, now=timezone.now()),
                email=f"{role}@example.test",
                full_name=role,
                password=PASSWORD,
                role=role,
                is_active=True,
            )

    def login(self, role):
        response = self.client.post(
            "/api/v1/auth/login", {"email": f"{role}@example.test", "password": PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {response.data['access']}")
        return response.data

    def vehicle(self, **overrides):
        body = {
            "registration_number": "HT-1",
            "vehicle_type": "van",
            "make": "M",
            "model": "M",
            "year": 2022,
            "capacity_kg": "1000.00",
            "odometer_km": "10.0",
            "acquisition_date": "2024-01-01",
            "acquisition_cost": "100.00",
            **overrides,
        }
        return self.client.post("/api/v1/vehicles", body, format="json")

    def test_authentication_required(self):
        response = self.client.get("/api/v1/vehicles")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.data["error"]["code"], "not_authenticated")

    def test_create_list_and_errors(self):
        self.login("administrator")
        self.assertEqual(self.vehicle().status_code, 201)
        self.assertEqual(self.vehicle().status_code, 409)
        self.assertEqual(self.vehicle(registration_number="HT-2", capacity_kg="-1").status_code, 400)
        self.assertEqual(self.vehicle(registration_number="HT-3", status="retired").status_code, 400)
        listing = self.client.get("/api/v1/vehicles?search=ht&page_size=5")
        self.assertEqual(listing.data["count"], 1)
        self.assertEqual(listing.data["results"][0]["capacity_kg"], "1000.00")

    def test_role_enforced_before_validation(self):
        self.login("operations_analyst")
        self.assertEqual(self.client.post("/api/v1/vehicles", {}, format="json").status_code, 403)

    def test_refresh_reuse_revokes_sessions(self):
        session = self.login("dispatcher")
        self.client.credentials()
        body = {"refresh": session["refresh"]}
        self.assertEqual(self.client.post("/api/v1/auth/refresh", body, format="json").status_code, 200)
        self.assertEqual(self.client.post("/api/v1/auth/refresh", body, format="json").status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {session['access']}")
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 401)
