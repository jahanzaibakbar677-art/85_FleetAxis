# FleetAxis — Handoff (after Phase 2)

Backend: `backend/`. Frontend: `frontend/`. Results are in PROJECT_REPORT.md.
**No request has ever been served by Django, and the frontend has never been connected to it.** Status: In Progress.

## Next: verify the integration
1. Install `backend/requirements-dev.txt`, create the database, migrate, seed (see README).
2. Run `python manage.py test api_tests` and `python -m pytest`. Fix any adapter errors first.
3. In `frontend/`: `npm install`, then `npm run typecheck`, `npm test`, `npm run build`. Fix findings from the
   official React types.
4. Run `python manage.py runserver 8000` and `node scripts/serve.mjs dist 5173`.
5. With the seeded accounts, repeat per role: sign in, token refresh after 15 minutes, one full trip lifecycle with
   proof of delivery, a work order, a fuel record, an incident with an action, every report, user administration.
6. Check specifically: validation error `details` from DRF, decimal scale, datetime parsing, the 429 response on
   auth endpoints, 204 responses.
7. Record results in PROJECT_REPORT.md. Only then consider moving the status from In Progress.

## Frontend map
| Path | Content |
|---|---|
| `src/api/client.ts` | API client, token refresh, pagination helper |
| `src/api/httpTransport.ts` | real adapter |
| `src/api/mock/` | mock adapter and synthetic fixtures; excluded from the real build |
| `src/navigation.ts` | menu and route permissions |
| `src/pages/`, `src/components/` | screens, forms, tables |
| `tests/` | unit and contract tests, browser workflows, test-only harness |

When the backend contract changes, update `types.ts`, the mock (`handlers.ts`, `schemas.ts`, `permissions.ts`), then
run the contract tests.

## Backend features the frontend cannot offer
File upload (proof of delivery and receipts are text references), deleting master data, a vehicle read endpoint for
drivers, a driver read endpoint for the maintenance manager, embedded names (ids only), password reset or e-mail,
live updates (use refresh), GPS or maps, server-side report export.

## Conventions
- Base URL `http://localhost:8000/api/v1`, **no trailing slashes**, JSON only.
- No CORS headers. Serve app and API from one origin (locally `frontend/scripts/serve.mjs` proxies `/api`).
- Auth header: `Authorization: Bearer <access>`. Access lasts 15 minutes, refresh 7 days.
- `POST /auth/refresh` returns a **new pair**; the old refresh token is dead. Reusing it signs the user out
  everywhere, so run only one refresh at a time (queue concurrent 401s; coordinate browser tabs).
- Password change, role change or deactivation invalidates existing tokens.
- Decimals are **strings**; parse before arithmetic and do not rely on the number of decimal places
  (the examples below come from the memory store; PostgreSQL returns the column scale, e.g. `"6500.00"`).
- Datetimes are ISO 8601 UTC (`...Z`); send an offset or `Z`. Dates are `YYYY-MM-DD`.
- Rates are percentages and are `null` when there is no data (show "—", not 0).
- Lists: `{count, page, page_size, results}`. Non-list collections (`users/assignees`, `vehicles/{id}/history`) are plain arrays.
- `204` responses have no body.
- Records reference each other by id (`vehicle_id`, `driver_id`); names are not embedded.

## Errors
`{"error": {"code": "...", "message": "...", "details": {}}}`

| Status | Codes |
|---|---|
| 400 | `validation_error` (details: field → messages), `parse_error` |
| 401 | `not_authenticated`, `token_invalid`, `token_reused`, `invalid_credentials`, `account_inactive` |
| 403 | `permission_denied` |
| 404 | `not_found` (also used for other drivers' records) |
| 409 | `conflict`, `duplicate` |
| 422 | `business_rule_violation`, `invalid_transition`, `assignment_blocked` (details.blockers), `over_capacity`, `not_departed`, `deliveries_pending`, `odometer_regression`, `actions_open` |
| 429 | `throttled` (auth endpoints, 30/min) |

Blocker codes: `vehicle_missing`, `driver_missing`, `vehicle_unavailable`, `driver_unavailable`, `license_expired`,
`license_class`, `over_capacity`, `vehicle_conflict`, `driver_conflict`, `maintenance_overdue`, `blocking_defect`,
`open_incident`, `too_early`, `window_expired`.

## Workflows
| Entity | Transitions |
|---|---|
| Trip | draft→scheduled/cancelled; scheduled→draft/dispatched/cancelled; dispatched→in_transit (start)/delayed/cancelled; in_transit→delayed/completed/cancelled; delayed→in_transit (resume)/completed (only if departed)/cancelled |
| Delivery | pending→delivered/partial/failed (trip departed) or cancelled |
| Vehicle (manual) | available→in_maintenance/out_of_service/retired; in_maintenance→available/out_of_service; out_of_service→available/in_maintenance/retired. `on_trip` is system only |
| Work order | open→in_progress/cancelled; in_progress→completed/cancelled |
| Incident | open→investigating/resolved; investigating→resolved (all actions done) |
| Defect | open→in_repair (via work order)→resolved; open→dismissed |
| Alert | active→acknowledged; resolved automatically |

Licence classes: B → van; C → van, rigid_truck, refrigerated; CE → all types.

## Screens and endpoints
| Screen | Endpoints | Roles |
|---|---|---|
| Sign in, session | `auth/login`, `auth/refresh`, `auth/me` (returns `permissions`; use it to build navigation) | all |
| Operations dashboard | `analytics/dashboard`, `alerts` | A FM D OA |
| Dispatch board | `trips?status=`, `trips/{id}`, `readiness`, `assignment-options`, action endpoints | A FM D |
| Driver "my trips" | `auth/me/driver`, `trips`, `deliveries/{id}/outcome`, `fuel`, `expenses`, `defects`, `incidents` | DR |
| Fleet and drivers | `vehicles`, `drivers`, history, fuel efficiency | A FM |
| Workshop | `maintenance/*`, `defects` | A MM |
| Incidents | `incidents`, actions, `users/assignees`, `actions/mine` | by permission |
| Reports | `analytics/*` | A FM OA (some D, MM) |
| User administration | `users` | A |

Contract gaps handled by the frontend: the maintenance manager and driver roles cannot call `analytics/dashboard` (build their home
page from lists); a driver has no vehicle read endpoint, so show the vehicle id from the trip or add one; no file
upload (send a text `file_reference`).

## Endpoint reference

Base path `/api/v1`. No trailing slashes. Role codes: A administrator, FM fleet manager, D dispatcher, DR driver, MM maintenance manager, OA operations analyst.

| Method | Path | Roles | Body (`?` = optional) | OK |
|---|---|---|---|---|
| GET | `health` | public |  | 200 |
| POST | `auth/register` | public | Register: `email`, `full_name`, `password` | 201 |
| POST | `auth/login` | public | Login: `email`, `password` | 200 |
| POST | `auth/refresh` | public | Refresh: `refresh` | 200 |
| POST | `auth/logout` | any signed-in | Refresh: `refresh` | 204 |
| GET | `auth/me` | any signed-in |  | 200 |
| PATCH | `auth/me` | any signed-in | Profile: `full_name` | 200 |
| POST | `auth/me/password` | any signed-in | PasswordChange: `current_password`, `new_password` | 204 |
| GET | `auth/me/driver` | any signed-in |  | 200 |
| GET | `users` | A |  | 200 |
| POST | `users` | A | UserCreate: `email`, `full_name`, `password`, `role`, `is_active` | 201 |
| GET | `users/assignees` | A, FM, D, MM |  | 200 |
| GET | `users/{id}` | A |  | 200 |
| PATCH | `users/{id}` | A | UserUpdate: `full_name?`, `role?`, `is_active?` | 200 |
| GET | `vehicles` | A, FM, D, MM, OA |  | 200 |
| POST | `vehicles` | A, FM | Vehicle: `registration_number`, `vehicle_type`, `make`, `model`, `year`, `capacity_kg`, `odometer_km`, `acquisition_date`, `acquisition_cost` | 201 |
| GET | `vehicles/{id}` | A, FM, D, MM, OA |  | 200 |
| PATCH | `vehicles/{id}` | A, FM | VehicleUpdate: `registration_number?`, `vehicle_type?`, `make?`, `model?`, `capacity_kg?`, `odometer_km?` | 200 |
| POST | `vehicles/{id}/status` | A, FM, MM | VehicleStatus: `status`, `reason` | 200 |
| GET | `vehicles/{id}/history` | A, FM, D, MM, OA |  | 200 |
| GET | `vehicles/{id}/fuel-efficiency` | A, FM, D, MM, OA |  | 200 |
| GET | `drivers` | A, FM, D, OA |  | 200 |
| POST | `drivers` | A, FM | Driver: `user_id?`, `employee_code`, `full_name`, `phone`, `license_number`, `license_class`, `license_expiry`, `employment_status?` | 201 |
| GET | `drivers/{id}` | A, FM, D, OA |  | 200 |
| PATCH | `drivers/{id}` | A, FM | DriverUpdate: `user_id?`, `employee_code?`, `full_name?`, `phone?`, `license_number?`, `license_class?`, `license_expiry?`, `employment_status?` | 200 |
| GET | `trips` | A, FM, D, DR, OA |  | 200 |
| POST | `trips` | A, FM, D | Trip: `reference`, `origin`, `destination`, `planned_start`, `planned_end`, `planned_distance_km`, `vehicle_id?`, `driver_id?` | 201 |
| GET | `trips/{id}` | A, FM, D, DR, OA |  | 200 |
| PATCH | `trips/{id}` | A, FM, D | TripUpdate: `origin?`, `destination?`, `planned_start?`, `planned_end?`, `planned_distance_km?`, `vehicle_id?`, `driver_id?` | 200 |
| GET | `trips/{id}/readiness` | A, FM, D, DR, OA |  | 200 |
| GET | `trips/{id}/assignment-options` | A, FM, D |  | 200 |
| POST | `trips/{id}/schedule` | A, FM, D | Note: `note?` | 200 |
| POST | `trips/{id}/unschedule` | A, FM, D | Note: `note?` | 200 |
| POST | `trips/{id}/dispatch` | A, FM, D | Note: `note?` | 200 |
| POST | `trips/{id}/start` | A, D, DR | Note: `note?` | 200 |
| POST | `trips/{id}/delay` | A, D, DR | Delay: `note`, `revised_eta` | 200 |
| POST | `trips/{id}/resume` | A, D, DR | Note: `note?` | 200 |
| POST | `trips/{id}/complete` | A, D, DR | Complete: `end_odometer_km`, `note?` | 200 |
| POST | `trips/{id}/cancel` | A, FM, D | Reason: `reason` | 200 |
| GET | `trips/{id}/costs` | A, FM, D, DR, OA |  | 200 |
| GET | `deliveries` | A, FM, D, DR, OA |  | 200 |
| POST | `deliveries` | A, FM, D | Delivery: `trip_id`, `reference`, `recipient_name`, `recipient_contact`, `address`, `quantity`, `weight_kg` | 201 |
| GET | `deliveries/{id}` | A, FM, D, DR, OA |  | 200 |
| POST | `deliveries/{id}/outcome` | A, D, DR | Outcome: `outcome`, `delivered_quantity?`, `reason?`, `proof?` | 200 |
| POST | `deliveries/{id}/delay` | A, D, DR | Reason: `reason` | 200 |
| POST | `deliveries/{id}/cancel` | A, FM, D |  | 200 |
| POST | `deliveries/{id}/redeliver` | A, FM, D | Redeliver: `trip_id`, `reference` | 201 |
| GET | `maintenance/schedules` | A, FM, D, MM, OA |  | 200 |
| POST | `maintenance/schedules` | A, MM | Schedule: `vehicle_id`, `name`, `interval_days?`, `interval_km?`, `next_due_date?`, `next_due_km?` | 201 |
| PATCH | `maintenance/schedules/{id}` | A, MM | ScheduleUpdate: `next_due_date?`, `next_due_km?`, `is_active?` | 200 |
| GET | `maintenance/work-orders` | A, FM, D, MM, OA |  | 200 |
| POST | `maintenance/work-orders` | A, MM | WorkOrder: `vehicle_id`, `kind`, `description`, `scheduled_for`, `schedule_id?`, `defect_ids?` | 201 |
| GET | `maintenance/work-orders/{id}` | A, FM, D, MM, OA |  | 200 |
| POST | `maintenance/work-orders/{id}/start` | A, MM |  | 200 |
| POST | `maintenance/work-orders/{id}/complete` | A, MM | WorkOrderComplete: `cost`, `service_notes` | 200 |
| POST | `maintenance/work-orders/{id}/cancel` | A, MM | Reason: `reason` | 200 |
| GET | `defects` | all roles |  | 200 |
| POST | `defects` | A, FM, DR, MM | Defect: `vehicle_id`, `severity`, `description` | 201 |
| POST | `defects/{id}/dismiss` | A, MM |  | 200 |
| GET | `fuel` | A, FM, DR, OA |  | 200 |
| POST | `fuel` | A, FM, DR | Fuel: `vehicle_id`, `trip_id?`, `filled_at`, `litres`, `total_cost`, `odometer_km`, `is_full_tank`, `station`, `receipt_reference` | 201 |
| GET | `expenses` | A, FM, D, DR, OA |  | 200 |
| POST | `expenses` | A, FM, D, DR | Expense: `trip_id`, `category`, `amount`, `description`, `incurred_at` | 201 |
| GET | `incidents` | all roles |  | 200 |
| POST | `incidents` | A, FM, D, DR, MM | Incident: `kind`, `severity`, `description`, `occurred_at`, `vehicle_id?`, `driver_id?`, `trip_id?` | 201 |
| GET | `incidents/{id}` | all roles |  | 200 |
| POST | `incidents/{id}/status` | A, FM, D, MM | IncidentStatus: `status`, `resolution?` | 200 |
| POST | `incidents/{id}/actions` | A, FM, D, MM | Action: `description`, `assignee_id`, `due_date` | 201 |
| GET | `actions/mine` | all roles |  | 200 |
| POST | `actions/{id}/complete` | all roles | ActionComplete: `note` | 200 |
| GET | `alerts` | A, FM, D, MM, OA |  | 200 |
| POST | `alerts/refresh` | A, FM, D, MM |  | 200 |
| POST | `alerts/{id}/acknowledge` | A, FM, D, MM |  | 200 |
| GET | `analytics/dashboard` | A, FM, D, OA |  | 200 |
| GET | `analytics/fleet-utilization` | A, FM, OA |  | 200 |
| GET | `analytics/availability` | A, FM, OA |  | 200 |
| GET | `analytics/trips` | A, FM, D, OA |  | 200 |
| GET | `analytics/deliveries` | A, FM, D, OA |  | 200 |
| GET | `analytics/fuel` | A, FM, OA |  | 200 |
| GET | `analytics/maintenance` | A, FM, MM, OA |  | 200 |
| GET | `analytics/drivers` | A, FM, D, OA |  | 200 |

## Request body field types

- **Register**: `email` email; `full_name` string≤120; `password` string≤128
- **Login**: `email` email; `password` string≤128
- **Refresh**: `refresh` string≤2000
- **Profile**: `full_name` string≤120
- **PasswordChange**: `current_password` string≤128; `new_password` string≤128
- **UserCreate**: `email` email; `full_name` string≤120; `password` string≤128; `role` administrator|fleet_manager|dispatcher|driver|maintenance_manager|operations_analyst; `is_active` bool
- **UserUpdate**: `full_name` string≤120; `role` administrator|fleet_manager|dispatcher|driver|maintenance_manager|operations_analyst; `is_active` bool
- **Vehicle**: `registration_number` string≤20; `vehicle_type` van|rigid_truck|articulated|refrigerated; `make` string≤60; `model` string≤60; `year` int; `capacity_kg` decimal; `odometer_km` decimal; `acquisition_date` date; `acquisition_cost` decimal
- **VehicleUpdate**: `registration_number` string≤20; `vehicle_type` van|rigid_truck|articulated|refrigerated; `make` string≤60; `model` string≤60; `capacity_kg` decimal; `odometer_km` decimal
- **VehicleStatus**: `status` available|in_maintenance|out_of_service|retired; `reason` string≤300
- **Driver**: `user_id` id; `employee_code` string≤20; `full_name` string≤120; `phone` string≤30; `license_number` string≤40; `license_class` B|C|CE; `license_expiry` date; `employment_status` active|on_leave|suspended|terminated
- **DriverUpdate**: `user_id` id; `employee_code` string≤20; `full_name` string≤120; `phone` string≤30; `license_number` string≤40; `license_class` B|C|CE; `license_expiry` date; `employment_status` active|on_leave|suspended|terminated
- **Trip**: `reference` string≤30; `origin` string≤120; `destination` string≤120; `planned_start` datetime; `planned_end` datetime; `planned_distance_km` decimal; `vehicle_id` id; `driver_id` id
- **TripUpdate**: `origin` string≤120; `destination` string≤120; `planned_start` datetime; `planned_end` datetime; `planned_distance_km` decimal; `vehicle_id` id; `driver_id` id
- **Note**: `note` string≤500
- **Reason**: `reason` string≤300
- **Delay**: `note` string≤500; `revised_eta` datetime
- **Complete**: `end_odometer_km` decimal; `note` string≤500
- **Delivery**: `trip_id` id; `reference` string≤30; `recipient_name` string≤120; `recipient_contact` string≤60; `address` string≤200; `quantity` int; `weight_kg` decimal
- **Proof**: `received_by` string≤120; `method` signature|photo|pin_code; `file_reference` string≤200; `note` string≤300
- **Outcome**: `outcome` delivered|partial|failed; `delivered_quantity` int; `reason` string≤300; `proof` Proof object
- **Redeliver**: `trip_id` id; `reference` string≤30
- **Schedule**: `vehicle_id` id; `name` string≤100; `interval_days` int; `interval_km` int; `next_due_date` date; `next_due_km` decimal
- **ScheduleUpdate**: `next_due_date` date; `next_due_km` decimal; `is_active` bool
- **WorkOrder**: `vehicle_id` id; `kind` service|repair|inspection; `description` string≤500; `scheduled_for` date; `schedule_id` id; `defect_ids` id[]
- **WorkOrderComplete**: `cost` decimal; `service_notes` string≤1000
- **Defect**: `vehicle_id` id; `severity` low|medium|high|critical; `description` string≤500
- **Fuel**: `vehicle_id` id; `trip_id` id; `filled_at` datetime; `litres` decimal; `total_cost` decimal; `odometer_km` decimal; `is_full_tank` bool; `station` string≤100; `receipt_reference` string≤60
- **Expense**: `trip_id` id; `category` toll|parking|allowance|loading|other; `amount` decimal; `description` string≤300; `incurred_at` datetime
- **Incident**: `kind` accident|breakdown|delay|other; `severity` low|medium|high|critical; `description` string≤1000; `occurred_at` datetime; `vehicle_id` id; `driver_id` id; `trip_id` id
- **IncidentStatus**: `status` investigating|resolved; `resolution` string≤1000
- **Action**: `description` string≤500; `assignee_id` id; `due_date` date
- **ActionComplete**: `note` string≤500

## List query parameters

All lists also accept `page` (default 1), `page_size` (default 20, max 100) and `ordering` (prefix `-` for descending; `id` always allowed). Unknown parameters return 400.

| Path | Filters | Search fields | Ordering fields |
|---|---|---|---|
| `users` | `role`, `is_active` | email, full_name | email, full_name, created_at |
| `vehicles` | `status`, `vehicle_type` | registration_number, make, model | registration_number, odometer_km, capacity_kg, acquisition_date |
| `drivers` | `employment_status`, `license_class`, `license_expires_before` | full_name, employee_code, license_number | full_name, license_expiry |
| `trips` | `status`, `vehicle_id`, `driver_id`, `start_from`, `start_to` | reference, origin, destination | planned_start, reference, status |
| `deliveries` | `status`, `trip_id`, `is_delayed` | reference, recipient_name, address | reference, delivered_at, created_at |
| `maintenance/schedules` | `vehicle_id`, `is_active` | name | next_due_date, name |
| `maintenance/work-orders` | `status`, `kind`, `vehicle_id` | description | scheduled_for, cost, created_at |
| `defects` | `status`, `severity`, `vehicle_id` | description | created_at |
| `fuel` | `vehicle_id`, `trip_id`, `driver_id` | station, receipt_reference | filled_at, total_cost, odometer_km |
| `expenses` | `trip_id`, `category` | description | incurred_at, amount |
| `incidents` | `status`, `severity`, `kind`, `vehicle_id`, `driver_id`, `trip_id` | reference, description | occurred_at |
| `actions/mine` | `status` | — | due_date |
| `alerts` | `status`, `kind`, `severity`, `entity_type` | message | created_at |

## Examples

Captured from the real route table running on the in-memory store with seed data (not over HTTP). Arrays are cut to one item and tokens shortened.

### Login

```
POST /api/v1/auth/login
```
Request:
```json
{"email": "dispatch@example.test", "password": "Seed-pass-2026"}
```
Response 200:
```json
{"access": "eyJhbGciOiJIUzI1Ni...", "refresh": "eyJhbGciOiJIUzI1Ni...", "token_type": "Bearer", "expires_in": 900, "user": {"id": 3, "email": "dispatch@example.test", "full_name": "Dana Dispatch", "role": "dispatcher", "is_active": true, "created_at": "2026-10-20T09:00:00Z"}}
```

### Current user

```
GET /api/v1/auth/me
```
Response 200:
```json
{"id": 3, "email": "dispatch@example.test", "full_name": "Dana Dispatch", "role": "dispatcher", "is_active": true, "created_at": "2026-10-20T09:00:00Z", "permissions": ["actions.complete", "alerts.manage", "alerts.read", "analytics.operations", "defects.read", "deliveries.manage", "deliveries.read", "deliveries.record", "drivers.read", "expenses.read", "expenses.write", "incidents.manage", "incidents.read", "incidents.report", "maintenance.read", "trips.plan", "trips.progress", "trips.read", "users.lookup", "vehicles.read"]}
```

### Vehicle list

```
GET /api/v1/vehicles?status=available&page_size=1
```
Response 200:
```json
{"count": 5, "page": 1, "page_size": 1, "results": [{"id": 7, "registration_number": "FX-REF-401", "vehicle_type": "refrigerated", "make": "Polarway", "model": "C12", "year": 2021, "capacity_kg": "6500", "odometer_km": "76745", "acquisition_date": "2024-11-19", "acquisition_cost": "58500", "status": "available", "created_at": "2026-10-20T09:00:00Z"}]}
```

### Driver list (derived fields)

```
GET /api/v1/drivers?page_size=1&ordering=license_expiry
```
Response 200:
```json
{"count": 6, "page": 1, "page_size": 1, "results": [{"id": 5, "user_id": 10, "employee_code": "EMP-005", "full_name": "Demo Driver Five", "phone": "+1-555-0105", "license_number": "LIC-DEMO-0005", "license_class": "C", "license_expiry": "2026-11-22", "employment_status": "active", "created_at": "2026-10-20T09:00:00Z", "license_state": "expired", "availability": "unavailable", "active_trip_id": null}]}
```

### Trip detail

```
GET /api/v1/trips/22
```
Response 200:
```json
{"id": 22, "reference": "TRP-0101", "origin": "Elm Valley Hub", "destination": "Ridgeport", "planned_start": "2026-12-04T07:00:00Z", "planned_end": "2026-12-04T15:00:00Z", "planned_distance_km": "240", "vehicle_id": 5, "driver_id": 1, "status": "in_transit", "actual_start": "2026-12-04T07:00:00Z", "actual_end": null, "start_odometer_km": "245315", "end_odometer_km": null, "revised_eta": null, "was_delayed": false, "cancellation_reason": null, "created_by_id": 3, "created_at": "2026-12-02T09:00:00Z", "load_kg": "500", "deliveries": [{"id": 43, "redelivery_of_id": null, "reference": "DLV-0101-1", "recipient_name": "Sample Customer 101-1", "recipient_contact": "+1-555-0199", "address": "10 Example Road, Ridgeport", "quantity": 12, "weight_kg": "300", "trip_id": 22, "status": "pending", "delivered_quantity": 0, "is_delayed": false, "outcome_reason": null, "delivered_at": null, "created_at": "2026-12-02T09:00:00Z"}], "history": [{"id": 109, "trip_id": 22, "from_status": null, "to_status": "draft", "note": "Trip created", "actor_id": 3, "created_at": "2026-12-02T09:00:00Z"}]}
```

### Dispatch readiness (blocked)

```
GET /api/v1/trips/26/readiness
```
Response 200:
```json
{"trip_id": 26, "status": "draft", "applicable": true, "ready": false, "blockers": [{"code": "driver_conflict", "message": "Driver is committed to trip TRP-0101."}]}
```

### Dispatch refused by a business rule

```
POST /api/v1/trips/24/dispatch
```
Response 422:
```json
{"error": {"code": "assignment_blocked", "message": "The vehicle and driver cannot take this trip.", "details": {"blockers": [{"code": "too_early", "message": "Dispatch opens 24 hours before the planned start."}]}}}
```

### Record a partial delivery

```
POST /api/v1/deliveries/43/outcome
```
Request:
```json
{"outcome": "partial", "delivered_quantity": 5, "reason": "Short loaded", "proof": {"received_by": "Clerk", "method": "signature", "file_reference": "pod/x.png"}}
```
Response 200:
```json
{"id": 43, "redelivery_of_id": null, "reference": "DLV-0101-1", "recipient_name": "Sample Customer 101-1", "recipient_contact": "+1-555-0199", "address": "10 Example Road, Ridgeport", "quantity": 12, "weight_kg": "300", "trip_id": 22, "status": "partial", "delivered_quantity": 5, "is_delayed": false, "outcome_reason": "Short loaded", "delivered_at": "2026-12-04T09:00:00Z", "created_at": "2026-12-02T09:00:00Z"}
```

### Delivery detail

```
GET /api/v1/deliveries/43
```
Response 200:
```json
{"id": 43, "redelivery_of_id": null, "reference": "DLV-0101-1", "recipient_name": "Sample Customer 101-1", "recipient_contact": "+1-555-0199", "address": "10 Example Road, Ridgeport", "quantity": 12, "weight_kg": "300", "trip_id": 22, "status": "partial", "delivered_quantity": 5, "is_delayed": false, "outcome_reason": "Short loaded", "delivered_at": "2026-12-04T09:00:00Z", "created_at": "2026-12-02T09:00:00Z", "proof": {"id": 42, "note": "", "received_by": "Clerk", "method": "signature", "file_reference": "pod/x.png", "delivery_id": 43, "recorded_by_id": 3, "recorded_at": "2026-12-04T09:00:00Z"}, "history": [{"id": 85, "delivery_id": 43, "from_status": null, "to_status": "pending", "note": "Delivery created", "actor_id": 3, "created_at": "2026-12-02T09:00:00Z"}]}
```

### Maintenance schedules

```
GET /api/v1/maintenance/schedules?page_size=1
```
Response 200:
```json
{"count": 2, "page": 1, "page_size": 1, "results": [{"id": 2, "vehicle_id": 2, "name": "Brake inspection", "interval_days": 60, "next_due_date": "2026-11-28", "interval_km": null, "next_due_km": null, "is_active": true, "is_overdue": true, "overdue_reasons": ["due 2026-11-28"]}]}
```

### Trip costs

```
GET /api/v1/trips/1/costs
```
Response 200:
```json
{"trip_id": 1, "fuel_cost": "120.53", "expense_cost": "18.50", "expenses_by_category": {"toll": "18.50"}, "total_cost": "139.03", "distance_km": "240", "cost_per_km": "0.58"}
```

### Incident detail

```
GET /api/v1/incidents/1
```
Response 200:
```json
{"id": 1, "reference": "INC-00001", "kind": "breakdown", "severity": "medium", "description": "Coolant warning, roadside check", "vehicle_id": 4, "driver_id": 2, "trip_id": 23, "status": "open", "occurred_at": "2026-12-04T08:00:00Z", "resolution": null, "resolved_at": null, "reported_by_id": 3, "created_at": "2026-12-04T08:00:00Z", "actions": [{"id": 1, "incident_id": 1, "description": "Arrange roadside technician", "assignee_id": 4, "due_date": "2026-12-04", "status": "open", "completion_note": null, "completed_at": null}]}
```

### Alerts

```
GET /api/v1/alerts?page_size=1
```
Response 200:
```json
{"count": 4, "page": 1, "page_size": 1, "results": [{"id": 4, "kind": "trip_delayed", "severity": "warning", "entity_type": "trip", "entity_id": 23, "message": "Trip TRP-0102 is marked delayed.", "dedup_key": "delay:trip:23", "status": "active", "acknowledged_by_id": null, "created_at": "2026-12-04T09:00:00Z", "resolved_at": null}]}
```

### Analytics: dashboard

```
GET /api/v1/analytics/dashboard
```
Response 200:
```json
{"vehicles_total": 8, "vehicle_status_counts": {"available": 5, "on_trip": 2, "in_maintenance": 1}, "active_trips": 2, "scheduled_trips": 2, "delayed_trips": 1, "pending_deliveries": 8, "open_incidents": 1, "open_work_orders": 1, "open_alerts": 4}
```

### Analytics: fleet-utilization

```
GET /api/v1/analytics/fleet-utilization
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "fleet_utilization_pct": "2.3", "vehicles": [{"vehicle_id": 4, "registration_number": "FX-RIG-202", "trip_hours": "22.3", "utilization_pct": "3.2"}]}
```

### Analytics: availability

```
GET /api/v1/analytics/availability
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "status_counts": {"available": 5, "on_trip": 2, "in_maintenance": 1}, "downtime_hours": "24.0", "fleet_availability_pct": "99.6", "vehicles": [{"vehicle_id": 1, "registration_number": "FX-VAN-101", "status": "available", "downtime_hours": "0.0", "availability_pct": "100.0"}]}
```

### Analytics: trips

```
GET /api/v1/analytics/trips
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "total_trips": 23, "status_counts": {"completed": 21, "in_transit": 1, "delayed": 1}, "completion_rate_pct": "100.0", "delay_rate_pct": "14.3", "on_time_rate_pct": "85.7"}
```

### Analytics: deliveries

```
GET /api/v1/analytics/deliveries
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "total_deliveries": 46, "status_counts": {"pending": 3, "delivered": 38, "partial": 4, "failed": 1, "cancelled": 0}, "success_rate_pct": "88.4", "on_time_in_full_pct": "74.4", "unit_fill_rate_pct": "92.4", "delayed_count": 6}
```

### Analytics: fuel

```
GET /api/v1/analytics/fuel
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "total_litres": "1119.45", "total_cost": "1813.53", "average_price_per_litre": "1.620", "vehicles": [{"vehicle_id": 1, "registration_number": "FX-VAN-101", "litres": "77.40", "cost": "125.39", "measured_distance_km": "335", "measured_litres": "40.20", "litres_per_100km": "12.00", "km_per_litre": "8.33", "fuel_cost_per_km": "0.194"}]}
```

### Analytics: maintenance

```
GET /api/v1/analytics/maintenance
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "completed_work_orders": 1, "total_cost": "640.00", "cost_by_kind": {"service": "640.00"}, "cost_by_vehicle": [{"vehicle_id": 3, "cost": "640.00"}], "overdue_schedules": 1}
```

### Analytics: drivers

```
GET /api/v1/analytics/drivers
```
Response 200:
```json
{"date_from": "2026-11-05", "date_to": "2026-12-04", "drivers": [{"driver_id": 2, "full_name": "Demo Driver Two", "trips": 7, "completed": 6, "on_time_rate_pct": "83.3", "distance_km": "1460", "incidents": 1}]}
```

### Validation error

```
GET /api/v1/vehicles?page_size=500
```
Response 400:
```json
{"error": {"code": "validation_error", "message": "page must be >= 1 and page_size 1-100.", "details": {}}}
```

### Permission error

```
POST /api/v1/alerts/refresh
```
Response 403:
```json
{"error": {"code": "permission_denied", "message": "Role 'operations_analyst' lacks permission 'alerts.manage'.", "details": {}}}
```

## Permission matrix

| Permission | A | FM | D | DR | MM | OA |
|---|---|---|---|---|---|---|
| actions.complete | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| alerts.manage | ✓ | ✓ | ✓ |  | ✓ |  |
| alerts.read | ✓ | ✓ | ✓ |  | ✓ | ✓ |
| analytics.fleet | ✓ | ✓ |  |  |  | ✓ |
| analytics.maintenance | ✓ | ✓ |  |  | ✓ | ✓ |
| analytics.operations | ✓ | ✓ | ✓ |  |  | ✓ |
| defects.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| defects.report | ✓ | ✓ |  | ✓ | ✓ |  |
| deliveries.manage | ✓ | ✓ | ✓ |  |  |  |
| deliveries.read | ✓ | ✓ | ✓ | ✓ |  | ✓ |
| deliveries.record | ✓ |  | ✓ | ✓ |  |  |
| drivers.read | ✓ | ✓ | ✓ |  |  | ✓ |
| drivers.write | ✓ | ✓ |  |  |  |  |
| expenses.read | ✓ | ✓ | ✓ | ✓ |  | ✓ |
| expenses.write | ✓ | ✓ | ✓ | ✓ |  |  |
| fuel.read | ✓ | ✓ |  | ✓ |  | ✓ |
| fuel.write | ✓ | ✓ |  | ✓ |  |  |
| incidents.manage | ✓ | ✓ | ✓ |  | ✓ |  |
| incidents.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| incidents.report | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| maintenance.read | ✓ | ✓ | ✓ |  | ✓ | ✓ |
| maintenance.write | ✓ |  |  |  | ✓ |  |
| trips.plan | ✓ | ✓ | ✓ |  |  |  |
| trips.progress | ✓ |  | ✓ | ✓ |  |  |
| trips.read | ✓ | ✓ | ✓ | ✓ |  | ✓ |
| users.lookup | ✓ | ✓ | ✓ |  | ✓ |  |
| users.manage | ✓ |  |  |  |  |  |
| vehicles.read | ✓ | ✓ | ✓ |  | ✓ | ✓ |
| vehicles.status | ✓ | ✓ |  |  | ✓ |  |
| vehicles.write | ✓ | ✓ |  |  |  |  |
