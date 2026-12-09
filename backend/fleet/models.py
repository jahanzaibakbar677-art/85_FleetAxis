"""ORM mapping of sql/schema.sql. The SQL file owns the schema (managed = False)."""

from django.db import models


def fk(target, **kw):
    return models.ForeignKey(target, models.DO_NOTHING, related_name="+", **kw)


class User(models.Model):
    email = models.CharField(max_length=254)
    full_name = models.CharField(max_length=120)
    password_hash = models.CharField(max_length=200)
    role = models.CharField(max_length=30)
    is_active = models.BooleanField()
    failed_logins = models.IntegerField()
    locked_until = models.DateTimeField(null=True, blank=True)
    token_version = models.IntegerField()
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "users"


class RefreshToken(models.Model):
    user = fk(User)
    jti = models.CharField(max_length=64)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "refresh_tokens"


class Vehicle(models.Model):
    registration_number = models.CharField(max_length=20)
    vehicle_type = models.CharField(max_length=20)
    make = models.CharField(max_length=60)
    model = models.CharField(max_length=60)
    year = models.IntegerField()
    capacity_kg = models.DecimalField(max_digits=10, decimal_places=2)
    status = models.CharField(max_length=20)
    odometer_km = models.DecimalField(max_digits=10, decimal_places=1)
    acquisition_date = models.DateField()
    acquisition_cost = models.DecimalField(max_digits=12, decimal_places=2)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "vehicles"


class VehicleStatusHistory(models.Model):
    vehicle = fk(Vehicle)
    from_status = models.CharField(max_length=20, null=True, blank=True)
    to_status = models.CharField(max_length=20)
    reason = models.CharField(max_length=300)
    changed_by = fk(User, null=True, blank=True)
    changed_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "vehicle_status_history"


class Driver(models.Model):
    user = fk(User, null=True, blank=True)
    employee_code = models.CharField(max_length=20)
    full_name = models.CharField(max_length=120)
    phone = models.CharField(max_length=30)
    license_number = models.CharField(max_length=40)
    license_class = models.CharField(max_length=3)
    license_expiry = models.DateField()
    employment_status = models.CharField(max_length=20)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "drivers"


class Trip(models.Model):
    reference = models.CharField(max_length=30)
    origin = models.CharField(max_length=120)
    destination = models.CharField(max_length=120)
    planned_start = models.DateTimeField()
    planned_end = models.DateTimeField()
    planned_distance_km = models.DecimalField(max_digits=9, decimal_places=1)
    status = models.CharField(max_length=20)
    vehicle = fk(Vehicle, null=True, blank=True)
    driver = fk(Driver, null=True, blank=True)
    actual_start = models.DateTimeField(null=True, blank=True)
    actual_end = models.DateTimeField(null=True, blank=True)
    start_odometer_km = models.DecimalField(max_digits=10, decimal_places=1, null=True, blank=True)
    end_odometer_km = models.DecimalField(max_digits=10, decimal_places=1, null=True, blank=True)
    revised_eta = models.DateTimeField(null=True, blank=True)
    was_delayed = models.BooleanField()
    cancellation_reason = models.CharField(max_length=300, null=True, blank=True)
    created_by = fk(User)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "trips"


class TripEvent(models.Model):
    trip = fk(Trip)
    from_status = models.CharField(max_length=20, null=True, blank=True)
    to_status = models.CharField(max_length=20)
    note = models.CharField(max_length=500)
    actor = fk(User, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "trip_events"


class Delivery(models.Model):
    reference = models.CharField(max_length=30)
    trip = fk(Trip)
    recipient_name = models.CharField(max_length=120)
    recipient_contact = models.CharField(max_length=60)
    address = models.CharField(max_length=200)
    quantity = models.IntegerField()
    weight_kg = models.DecimalField(max_digits=10, decimal_places=2)
    status = models.CharField(max_length=20)
    delivered_quantity = models.IntegerField()
    is_delayed = models.BooleanField()
    outcome_reason = models.CharField(max_length=300, null=True, blank=True)
    delivered_at = models.DateTimeField(null=True, blank=True)
    redelivery_of = fk("self", null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "deliveries"


class DeliveryProof(models.Model):
    delivery = fk(Delivery)
    received_by = models.CharField(max_length=120)
    method = models.CharField(max_length=20)
    file_reference = models.CharField(max_length=200)
    note = models.CharField(max_length=300)
    recorded_by = fk(User)
    recorded_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "delivery_proofs"


class DeliveryEvent(models.Model):
    delivery = fk(Delivery)
    from_status = models.CharField(max_length=20, null=True, blank=True)
    to_status = models.CharField(max_length=20)
    note = models.CharField(max_length=300)
    actor = fk(User, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "delivery_events"


class MaintenanceSchedule(models.Model):
    vehicle = fk(Vehicle)
    name = models.CharField(max_length=100)
    interval_days = models.IntegerField(null=True, blank=True)
    interval_km = models.IntegerField(null=True, blank=True)
    next_due_date = models.DateField(null=True, blank=True)
    next_due_km = models.DecimalField(max_digits=10, decimal_places=1, null=True, blank=True)
    is_active = models.BooleanField()

    class Meta:
        managed = False
        db_table = "maintenance_schedules"


class WorkOrder(models.Model):
    vehicle = fk(Vehicle)
    schedule = fk(MaintenanceSchedule, null=True, blank=True)
    kind = models.CharField(max_length=20)
    description = models.CharField(max_length=500)
    status = models.CharField(max_length=20)
    scheduled_for = models.DateField()
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    service_notes = models.CharField(max_length=1000, null=True, blank=True)
    created_by = fk(User)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "work_orders"


class Defect(models.Model):
    vehicle = fk(Vehicle)
    reported_by = fk(User)
    severity = models.CharField(max_length=10)
    description = models.CharField(max_length=500)
    status = models.CharField(max_length=20)
    work_order = fk(WorkOrder, null=True, blank=True)
    created_at = models.DateTimeField()
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "defects"


class FuelRecord(models.Model):
    vehicle = fk(Vehicle)
    trip = fk(Trip, null=True, blank=True)
    driver = fk(Driver, null=True, blank=True)
    filled_at = models.DateTimeField()
    litres = models.DecimalField(max_digits=9, decimal_places=2)
    total_cost = models.DecimalField(max_digits=12, decimal_places=2)
    odometer_km = models.DecimalField(max_digits=10, decimal_places=1)
    is_full_tank = models.BooleanField()
    station = models.CharField(max_length=100)
    receipt_reference = models.CharField(max_length=60)
    created_by = fk(User)

    class Meta:
        managed = False
        db_table = "fuel_records"


class TripExpense(models.Model):
    trip = fk(Trip)
    category = models.CharField(max_length=20)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    description = models.CharField(max_length=300)
    incurred_at = models.DateTimeField()
    created_by = fk(User)

    class Meta:
        managed = False
        db_table = "trip_expenses"


class Incident(models.Model):
    reference = models.CharField(max_length=30)
    kind = models.CharField(max_length=20)
    severity = models.CharField(max_length=10)
    description = models.CharField(max_length=1000)
    vehicle = fk(Vehicle, null=True, blank=True)
    driver = fk(Driver, null=True, blank=True)
    trip = fk(Trip, null=True, blank=True)
    status = models.CharField(max_length=20)
    occurred_at = models.DateTimeField()
    resolution = models.CharField(max_length=1000, null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    reported_by = fk(User)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "incidents"


class IncidentAction(models.Model):
    incident = fk(Incident)
    description = models.CharField(max_length=500)
    assignee = fk(User)
    due_date = models.DateField()
    status = models.CharField(max_length=10)
    completion_note = models.CharField(max_length=500, null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "incident_actions"


class Alert(models.Model):
    kind = models.CharField(max_length=30)
    severity = models.CharField(max_length=10)
    entity_type = models.CharField(max_length=30)
    entity_id = models.BigIntegerField()
    message = models.CharField(max_length=300)
    dedup_key = models.CharField(max_length=80)
    status = models.CharField(max_length=15)
    acknowledged_by = fk(User, null=True, blank=True)
    created_at = models.DateTimeField()
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "alerts"


ALL_MODELS = (
    User,
    RefreshToken,
    Vehicle,
    VehicleStatusHistory,
    Driver,
    Trip,
    TripEvent,
    Delivery,
    DeliveryProof,
    DeliveryEvent,
    MaintenanceSchedule,
    WorkOrder,
    Defect,
    FuelRecord,
    TripExpense,
    Incident,
    IncidentAction,
    Alert,
)
