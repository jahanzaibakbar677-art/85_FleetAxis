"""Input validation. Class names are referenced by name from the route table."""

from decimal import Decimal

from rest_framework import serializers as s

from ..core.permissions import ROLES

VEHICLE_TYPES = ("van", "rigid_truck", "articulated", "refrigerated")
VEHICLE_STATUSES = ("available", "in_maintenance", "out_of_service", "retired")
EMPLOYMENT = ("active", "on_leave", "suspended", "terminated")
CLASSES = ("B", "C", "CE")
SEVERITY = ("low", "medium", "high", "critical")


class StrictSerializer(s.Serializer):
    """Rejects unknown fields instead of silently ignoring them."""

    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = set(data.keys()) - set(self.fields)
            if unknown:
                raise s.ValidationError({name: ["Unknown field."] for name in sorted(unknown)})
        return super().to_internal_value(data)


def dec(digits=12, places=2, minimum="0", **kw):
    return s.DecimalField(max_digits=digits, decimal_places=places, min_value=Decimal(minimum), **kw)


def pk(**kw):
    return s.IntegerField(min_value=1, **kw)


def text(length, **kw):
    return s.CharField(max_length=length, **kw)


def optional_text(length):
    return s.CharField(max_length=length, required=False, allow_blank=True)


class Register(StrictSerializer):
    email = s.EmailField()
    full_name = text(120)
    password = text(128, trim_whitespace=False)


class Login(StrictSerializer):
    email = s.EmailField()
    password = text(128, trim_whitespace=False)


class Refresh(StrictSerializer):
    refresh = text(2000)


class Profile(StrictSerializer):
    full_name = text(120)


class PasswordChange(StrictSerializer):
    current_password = text(128, trim_whitespace=False)
    new_password = text(128, trim_whitespace=False)


class UserCreate(Register):
    role = s.ChoiceField(ROLES)
    is_active = s.BooleanField()


class UserUpdate(StrictSerializer):
    full_name = text(120, required=False)
    role = s.ChoiceField(ROLES, required=False)
    is_active = s.BooleanField(required=False)


class Vehicle(StrictSerializer):
    registration_number = text(20)
    vehicle_type = s.ChoiceField(VEHICLE_TYPES)
    make = text(60)
    model = text(60)
    year = s.IntegerField(min_value=1980, max_value=2100)
    capacity_kg = dec(10, 2, "0.01")
    odometer_km = dec(10, 1)
    acquisition_date = s.DateField()
    acquisition_cost = dec()


class VehicleUpdate(StrictSerializer):
    registration_number = text(20, required=False)
    vehicle_type = s.ChoiceField(VEHICLE_TYPES, required=False)
    make = text(60, required=False)
    model = text(60, required=False)
    capacity_kg = dec(10, 2, "0.01", required=False)
    odometer_km = dec(10, 1, required=False)


class VehicleStatus(StrictSerializer):
    status = s.ChoiceField(VEHICLE_STATUSES)
    reason = text(300)


class Driver(StrictSerializer):
    user_id = pk(required=False, allow_null=True)
    employee_code = text(20)
    full_name = text(120)
    phone = text(30)
    license_number = text(40)
    license_class = s.ChoiceField(CLASSES)
    license_expiry = s.DateField()
    employment_status = s.ChoiceField(EMPLOYMENT, required=False)


class DriverUpdate(StrictSerializer):
    user_id = pk(required=False, allow_null=True)
    employee_code = text(20, required=False)
    full_name = text(120, required=False)
    phone = text(30, required=False)
    license_number = text(40, required=False)
    license_class = s.ChoiceField(CLASSES, required=False)
    license_expiry = s.DateField(required=False)
    employment_status = s.ChoiceField(EMPLOYMENT, required=False)


class Trip(StrictSerializer):
    reference = text(30)
    origin = text(120)
    destination = text(120)
    planned_start = s.DateTimeField()
    planned_end = s.DateTimeField()
    planned_distance_km = dec(9, 1, "0.1")
    vehicle_id = pk(required=False, allow_null=True)
    driver_id = pk(required=False, allow_null=True)


class TripUpdate(StrictSerializer):
    origin = text(120, required=False)
    destination = text(120, required=False)
    planned_start = s.DateTimeField(required=False)
    planned_end = s.DateTimeField(required=False)
    planned_distance_km = dec(9, 1, "0.1", required=False)
    vehicle_id = pk(required=False, allow_null=True)
    driver_id = pk(required=False, allow_null=True)


class Note(StrictSerializer):
    note = optional_text(500)


class Reason(StrictSerializer):
    reason = text(300)


class Delay(StrictSerializer):
    note = text(500)
    revised_eta = s.DateTimeField()


class Complete(StrictSerializer):
    end_odometer_km = dec(10, 1)
    note = optional_text(500)


class Delivery(StrictSerializer):
    trip_id = pk()
    reference = text(30)
    recipient_name = text(120)
    recipient_contact = text(60)
    address = text(200)
    quantity = s.IntegerField(min_value=1, max_value=1_000_000)
    weight_kg = dec(10, 2, "0.01")


class Proof(StrictSerializer):
    received_by = text(120)
    method = s.ChoiceField(("signature", "photo", "pin_code"))
    file_reference = text(200)
    note = optional_text(300)


class Outcome(StrictSerializer):
    outcome = s.ChoiceField(("delivered", "partial", "failed"))
    delivered_quantity = s.IntegerField(min_value=0, required=False)
    reason = text(300, required=False)
    proof = Proof(required=False)


class Redeliver(StrictSerializer):
    trip_id = pk()
    reference = text(30)


class Schedule(StrictSerializer):
    vehicle_id = pk()
    name = text(100)
    interval_days = s.IntegerField(min_value=1, required=False)
    interval_km = s.IntegerField(min_value=1, required=False)
    next_due_date = s.DateField(required=False)
    next_due_km = dec(10, 1, required=False)


class ScheduleUpdate(StrictSerializer):
    next_due_date = s.DateField(required=False)
    next_due_km = dec(10, 1, required=False)
    is_active = s.BooleanField(required=False)


class WorkOrder(StrictSerializer):
    vehicle_id = pk()
    kind = s.ChoiceField(("service", "repair", "inspection"))
    description = text(500)
    scheduled_for = s.DateField()
    schedule_id = pk(required=False, allow_null=True)
    defect_ids = s.ListField(child=pk(), required=False, max_length=50)


class WorkOrderComplete(StrictSerializer):
    cost = dec()
    service_notes = text(1000)


class Defect(StrictSerializer):
    vehicle_id = pk()
    severity = s.ChoiceField(SEVERITY)
    description = text(500)


class Fuel(StrictSerializer):
    vehicle_id = pk()
    trip_id = pk(required=False, allow_null=True)
    filled_at = s.DateTimeField()
    litres = dec(9, 2, "0.01")
    total_cost = dec(12, 2, "0.01")
    odometer_km = dec(10, 1)
    is_full_tank = s.BooleanField()
    station = text(100)
    receipt_reference = text(60)


class Expense(StrictSerializer):
    trip_id = pk()
    category = s.ChoiceField(("toll", "parking", "allowance", "loading", "other"))
    amount = dec(12, 2, "0.01")
    description = text(300)
    incurred_at = s.DateTimeField()


class Incident(StrictSerializer):
    kind = s.ChoiceField(("accident", "breakdown", "delay", "other"))
    severity = s.ChoiceField(SEVERITY)
    description = text(1000)
    occurred_at = s.DateTimeField()
    vehicle_id = pk(required=False, allow_null=True)
    driver_id = pk(required=False, allow_null=True)
    trip_id = pk(required=False, allow_null=True)


class IncidentStatus(StrictSerializer):
    status = s.ChoiceField(("investigating", "resolved"))
    resolution = text(1000, required=False)


class Action(StrictSerializer):
    description = text(500)
    assignee_id = pk()
    due_date = s.DateField()


class ActionComplete(StrictSerializer):
    note = text(500)
