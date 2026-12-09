"""Synthetic demo data, created through the real services so every record obeys the business rules.

All names, places and numbers are invented. Emails use the reserved example.test domain.
"""

from datetime import timedelta
from decimal import Decimal as D

from .services import Context, auth, fleet, trips
from .services import operations as ops

PEOPLE = (
    ("admin", "Avery Admin", "administrator"),
    ("fleet", "Farah Fleet", "fleet_manager"),
    ("dispatch", "Dana Dispatch", "dispatcher"),
    ("maintenance", "Morgan Wrench", "maintenance_manager"),
    ("analyst", "Ari Analyst", "operations_analyst"),
)
DRIVERS = (  # key, name, class, days until licence expiry, employment
    ("driver1", "Demo Driver One", "CE", 700, "active"),
    ("driver2", "Demo Driver Two", "C", 420, "active"),
    ("driver3", "Demo Driver Three", "CE", 18, "active"),
    ("driver4", "Demo Driver Four", "B", 365, "active"),
    ("driver5", "Demo Driver Five", "C", -12, "active"),
    ("driver6", "Demo Driver Six", "C", 500, "on_leave"),
)
VEHICLES = (  # registration, type, make, model, capacity, odometer
    ("FX-VAN-101", "van", "Northline", "Courier 35", 1400, 38200),
    ("FX-VAN-102", "van", "Northline", "Courier 35", 1400, 51750),
    ("FX-RIG-201", "rigid_truck", "Halberd", "R18", 9000, 120400),
    ("FX-RIG-202", "rigid_truck", "Halberd", "R18", 9000, 98300),
    ("FX-ART-301", "articulated", "Meridian", "T44", 24000, 244800),
    ("FX-ART-302", "articulated", "Meridian", "T44", 24000, 187600),
    ("FX-REF-401", "refrigerated", "Polarway", "C12", 6500, 76100),
    ("FX-VAN-103", "van", "Northline", "Courier 28", 1100, 12900),
)
ROUTES = (
    ("Harbor Depot", "Elm Valley Hub", 180),
    ("Elm Valley Hub", "Ridgeport", 240),
    ("North Yard", "Lakeside Market", 95),
    ("Harbor Depot", "Stonebridge", 310),
)


def build(store, now, password):
    def at(moment, user=None):
        return Context(store=store, now=moment, actor=user)

    start = now - timedelta(days=45)
    users = {}
    for key, name, role in PEOPLE:
        users[key] = auth.create_user(
            at(start), email=f"{key}@example.test", full_name=name, password=password, role=role, is_active=True
        )
    admin, planner, mechanic = users["admin"], users["dispatch"], users["maintenance"]
    drivers = []
    for index, (key, name, cls, days, employment) in enumerate(DRIVERS, 1):
        users[key] = auth.create_user(
            at(start), email=f"{key}@example.test", full_name=name, password=password, role="driver", is_active=True
        )
        drivers.append(
            fleet.create_driver(
                at(start, admin),
                user_id=users[key]["id"],
                employee_code=f"EMP-{index:03d}",
                full_name=name,
                phone=f"+1-555-01{index:02d}",
                license_number=f"LIC-DEMO-{index:04d}",
                license_class=cls,
                license_expiry=now.date() + timedelta(days=days),
                employment_status=employment,
            )
        )
    vehicles = [
        fleet.create_vehicle(
            at(start, admin),
            registration_number=reg,
            vehicle_type=kind,
            make=make,
            model=model,
            year=2021,
            capacity_kg=D(capacity),
            odometer_km=D(odometer),
            acquisition_date=(start - timedelta(days=700)).date(),
            acquisition_cost=D(capacity) * 9,
        )
        for reg, kind, make, model, capacity, odometer in VEHICLES
    ]

    def plan(number, day, vehicle, driver, hours=6, route=None, loads=((12, 300), (8, 200))):
        origin, destination, distance = route or ROUTES[number % len(ROUTES)]
        begin = (now + timedelta(days=day)).replace(minute=0, second=0, microsecond=0)
        created = at(min(begin - timedelta(days=2), now), planner)
        trip = trips.create_trip(
            created,
            reference=f"TRP-{number:04d}",
            origin=origin,
            destination=destination,
            planned_start=begin,
            planned_end=begin + timedelta(hours=hours),
            planned_distance_km=D(distance),
            vehicle_id=vehicles[vehicle]["id"],
            driver_id=drivers[driver]["id"],
        )
        for line, (quantity, weight) in enumerate(loads, 1):
            trips.create_delivery(
                created,
                trip_id=trip["id"],
                reference=f"DLV-{number:04d}-{line}",
                recipient_name=f"Sample Customer {number}-{line}",
                recipient_contact="+1-555-0199",
                address=f"{line * 10} Example Road, {destination}",
                quantity=quantity,
                weight_kg=D(weight),
            )
        return trip, created

    def depart(trip, when):
        trips.dispatch(at(when - timedelta(minutes=30), planner), trip["id"], "Pre-departure checks passed")
        trips.start(at(when, planner), trip["id"])

    def deliver(delivery, when, outcome="delivered"):
        extra = {}
        if outcome != "failed":
            extra["proof"] = {
                "received_by": "Goods-in clerk",
                "method": "signature",
                "file_reference": f"pod/{delivery['reference']}.png",
            }
        if outcome == "partial":
            extra.update(delivered_quantity=delivery["quantity"] // 2, reason="Pallet damaged in transit")
        if outcome == "failed":
            extra["reason"] = "Recipient site closed"
        trips.record_outcome(at(when, planner), delivery["id"], outcome=outcome, **extra)

    # Completed history. (vehicle index, driver index) pairs respect licence classes.
    pairs = ((0, 3), (2, 1), (4, 0), (6, 2), (1, 3), (3, 1), (5, 0))
    odometer = {i: D(v[5]) for i, v in enumerate(VEHICLES)}
    for number in range(1, 22):
        vehicle, driver = pairs[number % len(pairs)]
        trip, created = plan(number, -(23 - number), vehicle, driver)
        trips.schedule(created, trip["id"])
        begin, end = trip["planned_start"], trip["planned_end"]
        depart(trip, begin)
        late = number % 6 == 0
        if late:
            trips.delay(
                at(begin + timedelta(hours=2), planner),
                trip["id"],
                note="Road closure",
                revised_eta=end + timedelta(hours=2),
            )
        finish = end + timedelta(hours=2) if late else end - timedelta(minutes=20)
        for line, delivery in enumerate(store.select("deliveries", trip_id=trip["id"])):
            outcome = (
                "partial"
                if number % 7 == 0 and line == 0
                else "failed"
                if number % 11 == 0 and line == 1
                else "delivered"
            )
            deliver(delivery, finish - timedelta(minutes=30), outcome)
        distance = trip["planned_distance_km"]
        odometer[vehicle] += distance
        rate = D("0.12") if vehicle in (0, 1) else D("0.31")
        litres = (distance * rate).quantize(D("0.01"))
        ops.record_fuel(
            at(finish, planner),
            vehicle_id=vehicles[vehicle]["id"],
            trip_id=trip["id"],
            filled_at=finish - timedelta(minutes=5),
            litres=litres,
            total_cost=litres * D("1.62"),
            odometer_km=odometer[vehicle],
            is_full_tank=True,
            station="Demo Fuel Stop",
            receipt_reference=f"RCPT-{number:04d}",
        )
        ops.add_expense(
            at(finish, planner),
            trip_id=trip["id"],
            category="toll",
            amount=D("18.50"),
            description="Motorway toll",
            incurred_at=begin + timedelta(hours=1),
        )
        trips.complete(at(finish, planner), trip["id"], end_odometer_km=odometer[vehicle])

    # Maintenance: one completed service, one overdue plan, one vehicle in the workshop.
    service_plan = ops.create_schedule(
        at(start, mechanic),
        vehicle_id=vehicles[2]["id"],
        name="Quarterly service",
        interval_days=90,
        next_due_date=(now - timedelta(days=20)).date(),
    )
    order = ops.create_work_order(
        at(now - timedelta(days=1, hours=20), mechanic),
        vehicle_id=vehicles[2]["id"],
        schedule_id=service_plan["id"],
        kind="service",
        description="Quarterly service",
        scheduled_for=(now - timedelta(days=1)).date(),
    )
    ops.start_work_order(at(now - timedelta(days=1, hours=6), mechanic), order["id"])
    ops.complete_work_order(
        at(now - timedelta(days=1), mechanic),
        order["id"],
        cost=D("640.00"),
        service_notes="Oil, filters and brake inspection",
    )
    ops.create_schedule(
        at(start, mechanic),
        vehicle_id=vehicles[1]["id"],
        name="Brake inspection",
        interval_days=60,
        next_due_date=(now - timedelta(days=6)).date(),
    )
    defect = ops.report_defect(
        at(now - timedelta(days=1), admin),
        vehicle_id=vehicles[7]["id"],
        severity="high",
        description="Sliding door latch fails",
    )
    repair = ops.create_work_order(
        at(now - timedelta(hours=20), mechanic),
        vehicle_id=vehicles[7]["id"],
        kind="repair",
        description="Replace door latch",
        scheduled_for=now.date(),
        defect_ids=[defect["id"]],
    )
    ops.start_work_order(at(now - timedelta(hours=18), mechanic), repair["id"])

    # Live operations: one trip on the road, one delayed, two upcoming, one draft.
    moving, created = plan(101, 0, 4, 0, hours=10)
    moving = trips.update_trip(
        created, moving["id"], planned_start=now - timedelta(hours=2), planned_end=now + timedelta(hours=6)
    )
    trips.schedule(at(now - timedelta(hours=3), planner), moving["id"])
    depart(moving, now - timedelta(hours=2))
    held, created = plan(102, 0, 3, 1, hours=8)
    held = trips.update_trip(
        created, held["id"], planned_start=now - timedelta(hours=3), planned_end=now + timedelta(hours=4)
    )
    trips.schedule(at(now - timedelta(hours=4), planner), held["id"])
    depart(held, now - timedelta(hours=3))
    trips.delay(
        at(now - timedelta(hours=1), planner),
        held["id"],
        note="Breakdown assistance requested",
        revised_eta=now + timedelta(hours=7),
    )
    for number, day, vehicle, driver in ((103, 2, 0, 3), (104, 3, 6, 2)):
        trip, created = plan(number, day, vehicle, driver)
        trips.schedule(created, trip["id"])
    plan(105, 5, 5, 0, loads=((40, 8000),))

    incident = ops.report_incident(
        at(now - timedelta(hours=1), planner),
        kind="breakdown",
        severity="medium",
        description="Coolant warning, roadside check",
        trip_id=held["id"],
        occurred_at=now - timedelta(hours=1),
    )
    ops.add_action(
        at(now, planner),
        incident["id"],
        description="Arrange roadside technician",
        assignee_id=mechanic["id"],
        due_date=now.date(),
    )
    ops.refresh_alerts(at(now))
    return users
