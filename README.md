# FleetAxis — Fleet, Dispatch & Logistics Management Platform

Full-stack portfolio project **85** (Full Stack Development 10). Phase 1: Django backend. Phase 2: React frontend.

> **Status: In Progress. Frontend–backend integration is unverified.** The backend business layer, the PostgreSQL
> schema and the frontend (against a mock adapter and a test-only stand-in server) are tested. The Django/DRF layer
> has **never been run** and the frontend has **never talked to it**. Nothing was installed in either phase.

All data is synthetic.

## Stack
Python, Django, Django REST Framework, PostgreSQL 14+, JWT (PyJWT), role-based access control.
Frontend: React 19, TypeScript, plain CSS, esbuild. No router, UI or chart library.

## Architecture

```
HTTP → fleet/api/views.py        thin DRF adapter: authenticate, authorise, validate     (not run)
       fleet/api/serializers.py  input validation                                        (not run)
       fleet/api/routes.py       route table: method, path, permission, handler          (tested)
       fleet/api/listing.py      pagination, filtering, search, ordering                 (tested in memory)
       fleet/core/services/      business workflows, framework independent               (tested)
       fleet/core/rules.py       state machines, eligibility, formulas                   (tested)
       fleet/core/store.py       persistence interface + in-memory implementation        (tested)
       fleet/store_django.py     ORM implementation of that interface                    (not run)
       sql/schema.sql            18 tables, constraints, indexes (applied by migration)  (tested on PostgreSQL 16)
```

The store interface exists so that real workflows can be tested without Django. `models.py` is `managed = False`:
`sql/schema.sql` owns the schema and migration `fleet.0001` executes it.

## Features
- Accounts with six roles, PBKDF2 password hashing, access and rotating refresh tokens, lockout after 5 failures.
- Vehicles with validated status changes and history; drivers with derived availability and licence state.
- Trip workflow: draft → scheduled → dispatched → in transit ⇄ delayed → completed / cancelled, with history.
- Dispatch eligibility: licence expiry and class, capacity, overlapping reservations, active assignments, overdue
  maintenance, high/critical defects, critical accidents or breakdowns, 24-hour dispatch window.
- Deliveries: delivered / partial / failed, delay flag, proof-of-delivery metadata, re-delivery of the balance.
- Maintenance schedules (date and distance), work orders, defects, downtime.
- Fuel, trip expenses, trip cost and full-to-full fuel efficiency.
- Incidents with follow-up actions; alerts that are created and resolved idempotently.
- Eight analytics endpoints.

## Frontend (`frontend/`)

### Try it without installing anything (mock mode)
Open `frontend/dist-mock/index.html` in a browser. Pick a demo account (password `Mock-pass-2026`). A permanent
**MOCK MODE** banner is shown: data is synthetic, kept per browser tab, and **nothing reaches the backend**.
The banner also offers "Simulate outage" and "Reset data".

### Screens
- Sign in, driver account request, profile, password change.
- Role-aware home: operations dashboard (statistics, active trips, delayed deliveries, alerts), workshop overview
  (maintenance manager) or "My day" (driver).
- Vehicles and drivers: lists, create/edit, status changes, availability, licence state, history, fuel efficiency.
- Trips: planning, assignment with blocker reasons, readiness, schedule/dispatch/start/delay/resume/complete/cancel,
  deliveries, costs, history.
- Deliveries: tracking, outcomes with proof-of-delivery metadata, delay, cancel, re-delivery.
- Maintenance schedules, work orders and defects; fuel transactions and trip expenses.
- Incidents, follow-up actions, "My actions", operational alerts.
- Seven reports with date range, bar charts and CSV export; user administration (administrator).
- Server-side search, filters, sorting and pagination; client validation; loading, empty and error states;
  layout for desktop and phone widths.

### Architecture
```
pages/ components/      screens, forms, tables
navigation.ts router.ts hash routes; menu and route guards from auth/me.permissions
auth/AuthContext.tsx    session state
api/client.ts           the single API client: bearer token, one refresh at a time, cross-tab lock
api/transport.ts        adapter interface
api/httpTransport.ts    REAL adapter  -> same-origin /api/v1        (entry: main.http.tsx  -> dist/)
api/mock/               MOCK adapter, a TypeScript imitation        (entry: main.mock.tsx  -> dist-mock/)
```
The build fails if mock code reaches the real bundle. Mock fixtures are exported from the backend's synthetic seed
(`python scripts/export_mock_fixtures.py`). Tokens are stored in `localStorage` in the real build, which any script
running on the page could read; an HttpOnly cookie scheme would need backend changes.

### Run against the real backend (NOT YET VERIFIED)
Start Django on port 8000 (below), then:
```bash
cd frontend
node scripts/serve.mjs dist 5173      # needs only Node; serves the prebuilt app and proxies /api
```
Open `http://127.0.0.1:5173`. Set `FLEETAXIS_API` if the backend is elsewhere. This server is for local use only;
the backend sends no CORS headers, so any deployment must serve app and API from one origin.

### Rebuild and test (Node 22+)
```bash
cd frontend
npm install                 # NOT RUN in the build environment
npm run build               # dist/ and dist-mock/
npm run typecheck           # official React types; NOT RUN
npm test                    # 25 tests; the contract tests also need Python with PyJWT
python tests/ui/workflows.py mock       # Python Playwright + Chromium; also: harness, offline
```
Without `npm install`, `scripts/build.mjs` accepts `ESBUILD_PATH` and `NODE_PATH` pointing at existing copies, and
`typecheck:offline` uses a small local stand-in for React's types (JSX attributes are not checked).

## How it differs from FleetOps (Backend 12)
FleetOps is a Java/Quarkus multi-tenant API centred on vehicle operations, events and caching. FleetAxis is a
single-company dispatch and delivery product: consignment deliveries with proof and re-delivery, explainable
dispatch readiness, licence-class rules, incident follow-up, six job roles and a React interface.
The domains still overlap on vehicles, drivers, maintenance and fuel.

## Backend setup (not verified in the build environment)

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate                 # Windows; use `source .venv/bin/activate` elsewhere
pip install -r requirements-dev.txt
createdb fleetaxis                     # the DB user must be allowed to CREATE EXTENSION btree_gist
```
Set the variables listed in `.env.example` in your shell (the file is not loaded automatically). Then:
```bash
python manage.py migrate
python manage.py seed_demo             # needs SEED_PASSWORD and an empty database
python manage.py runserver 8000
python manage.py generate_alerts       # schedule this, e.g. every 15 minutes
```
Without seed data: `python manage.py create_admin you@example.test` (needs `ADMIN_PASSWORD`).

Demo accounts: `admin`, `fleet`, `dispatch`, `maintenance`, `analyst`, `driver1`–`driver6` `@example.test`,
all using your `SEED_PASSWORD`.

## Backend tests
```bash
python -m pytest                       # core + PostgreSQL checks (the latter skip without server binaries / on Windows)
python manage.py test api_tests        # HTTP tests; need Django, DRF and PostgreSQL
```

## API overview
Base `/api/v1`: `auth`, `users`, `vehicles`, `drivers`, `trips`, `deliveries`, `maintenance`, `defects`, `fuel`,
`expenses`, `incidents`, `actions`, `alerts`, `analytics`, `health`. Full contract in [HANDOFF.md](HANDOFF.md).

## Formulas
- L/100 km = litres ÷ distance × 100, full-to-full: all litres after the first full fill up to the last full fill.
- Utilization % = hours between actual departure and arrival ÷ calendar hours in the period.
- Availability % = 100 − (hours under started work orders ÷ calendar hours).
- Completion % = completed ÷ (completed + cancelled). Delay % = late completed ÷ completed.
- On-time-in-full % = full, undelayed deliveries ÷ deliveries with an outcome.
- Trip cost = fuel linked to the trip + trip expenses.

## Limitations
- Django, DRF, ORM adapter, migration, real HTTP behaviour and frontend–backend integration are unverified.
- The mock adapter re-implements backend rules in TypeScript and can drift from them. It does not issue real JWTs
  or throttle requests.
- Frontend type checking with official React types, `npm install`, Windows, non-Chromium browsers and an
  accessibility audit were not run.
- Records are referenced by id, so the frontend loads lists to resolve names (at most 2,000 per list). Drivers see
  vehicle ids and the maintenance manager driver ids, because those roles cannot read those records.
- The delayed-deliveries panel makes one extra request per delayed trip.
- No CORS configuration (use a dev-server proxy), file uploads (proof of delivery stores a reference only),
  e-mail, GPS, route optimisation, multi-currency, multi-tenancy or OpenAPI schema.
- No API to delete master data; records are retired, terminated, deactivated or cancelled.
- Licence and maintenance dates are evaluated in UTC.
- Analytics are computed in Python; fine at demo size, they should move to SQL aggregation for large data.
- Utilization and availability use today's non-retired fleet, including vehicles acquired during the period.
- Alerts update only when `generate_alerts` or `POST /alerts/refresh` runs.
- Authentication throttling uses Django's per-process cache.
