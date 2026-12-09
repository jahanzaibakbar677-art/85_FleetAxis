# FleetAxis — Project Report, 4 December 2026

**Overall status: In Progress.** Backend and frontend source are complete for the scope below. The Django application
has not been run, so frontend–backend integration is unverified.

## Phase 2: React frontend

### Environment
Linux cloud workspace: Node 22, React 19.2.8, TypeScript 6.0.3, esbuild, tsx, Python Playwright with Chromium, all
already present. No package was installed and no network access was used. Vite, a router, a UI library and
`@types/react` were not available. No frontend existed before this phase. Backend files were not changed.

### Results

| Check | Result |
|---|---|
| Build, real-API bundle (`dist/`) and mock bundle (`dist-mock/`) | **Passed** (esbuild, run through `scripts/build.mjs` with existing copies) |
| TypeScript strict check with the local React type stand-in | **Passed**, 0 errors (JSX attributes unchecked) |
| TypeScript check with official `@types/react` | **NOT RUN** (types unavailable) |
| Frontend tests (tsx, Node test runner) | **25 passed, 0 failed** |
| – API client and HTTP adapter | 6 passed |
| – validation, CSV, navigation and route guards per role | 10 passed |
| – mock vs backend route table, over loopback HTTP to a test-only harness | 9 passed |
| Browser workflows, mock build opened from file (Chromium) | **15 passed, 0 failed** (14 workflows + no page errors) |
| Browser workflows, real-API build → `serve.mjs` proxy → test-only harness | **14 passed, 0 failed** (13 workflows + no page errors) |
| Browser check, real-API build with no backend | **2 passed**: stays signed out, reports unreachable, no mock UI |
| Backend `pytest`, re-run on a working copy | **89 passed** |
| Real-API build against Django/DRF | **NOT RUN** |
| Real-API build against a database | **NOT RUN** |
| `npm install`, npm scripts as typed, Windows, Firefox/Safari, accessibility audit, load testing | **NOT RUN** |

### What the harness does and does not show
`tests/contract/harness.py` serves the backend's real route table, permission checks and services on `MemoryStore`
over Python's standard HTTP server. It shows that the HTTP adapter and screens agree with those rules, and that the
mock returns the same status, error code and field shapes for 36 read endpoints across six roles, for selected
invalid requests and for one multi-step operating cycle. It does **not** run Django, DRF serializers (input typing is
a stand-in), views, authentication classes, throttling, the ORM or PostgreSQL. It is not integration evidence for
the real application.

### Covered browser workflows
Sign in and failure, session reload, account request, vehicle create/validate/status/search, pagination, trip plan →
assign → dispatch → proof of delivery → expense → complete, driver scope and records, work-order refusal, incident
action and resolution, alert acknowledgement, CSV export, user creation and read-only role, phone layout, password
change, simulated outage (mock only).

### Defect found and fixed during testing
- A list's search timer could send the user back to page 1 shortly after the list opened.

# Phase 1: backend

## Backend environment
Linux cloud workspace: Python 3.13, PyJWT 2.15, pytest 9.1, Ruff, PostgreSQL 16 server.
Django, DRF, psycopg and django-filter were not installed. No installation or network access was attempted.

## Backend test results

| Check | Result |
|---|---|
| `pytest` total | **89 passed, 0 failed, 0 skipped** |
| – workflows and business rules (`test_workflows.py`) | 46 passed |
| – authentication, permissions, route contract (`test_auth_permissions.py`) | 23 passed |
| – analytics and seed (`test_analytics_seed.py`) | 7 passed |
| – schema, seed, constraints, ORM column names on real PostgreSQL 16 (`test_postgres.py`) | 13 passed |
| `ruff check`, `ruff format --check` | clean |
| `compileall` (all Python) | clean (syntax only) |
| `python manage.py test api_tests` (4 HTTP tests) | **NOT RUN** (Django unavailable) |
| `manage.py migrate`, `seed_demo`, `generate_alerts`, `create_admin` | **NOT RUN** |
| DRF serializers, views, authentication class, exception handler, throttling | **NOT RUN** |
| `DjangoStore` ORM queries, row locks, transactions against PostgreSQL | **NOT RUN** |
| API server start, real HTTP requests | **NOT RUN** |
| Concurrent dispatch under load | **NOT RUN** (database constraints tested single-session) |
| `pip install -r requirements.txt` / version compatibility | **NOT RUN** |

### What the tests do and do not show
- Workflow tests send requests through the real route table, permission check and services on `MemoryStore`.
  Payload field names are checked against the serializer source; DRF type coercion is **simulated** (tests pass
  already-typed values).
- `MemoryStore` does not enforce database constraints or concurrency. PostgreSQL tests load the generated seed into
  the real schema and confirm bad rows are rejected. They go through `psql`, not Django.

## Modules

| Module | Implemented |
|---|---|
| Auth and users | register (pending approval), login, lockout, JWT access/refresh rotation with reuse detection, logout, password change, user administration |
| Fleet | registration, unique plate, status machine, history, odometer protection |
| Drivers | profile, licence class and expiry, employment status, derived availability |
| Trips | planning, 7-state workflow, eligibility blockers, assignment options, history |
| Deliveries | quantities, weight, outcomes, proof metadata, delay flag, re-delivery |
| Maintenance | date/distance schedules, work orders, defects, vehicle hold and release, costs |
| Fuel and expenses | duplicate and odometer checks, efficiency, trip cost |
| Incidents and alerts | reference numbers, actions, closure rules, four alert kinds |
| Analytics | dashboard, utilization, availability, trips, deliveries, fuel, maintenance, drivers |

## Database
18 tables with foreign keys, check and unique constraints and supporting indexes. Two GiST exclusion constraints
stop overlapping reservations of a vehicle or driver; partial unique indexes allow one active trip per vehicle and
per driver, and one open alert per condition. Services lock vehicle and driver rows before dispatching, with the
constraints as a backstop (an integrity error maps to HTTP 409).

Deliberate denormalisation: `vehicles.status`, `vehicles.odometer_km`, `trips.was_delayed`.

## Security
Permission matrix enforced on the server before validation; drivers are limited to their own trips, deliveries,
fuel, expenses and incidents; private user fields never serialised; secrets come from the environment; unknown input
fields and query parameters are rejected.

## Defects found and fixed during testing
- Token expiry was checked against the system clock instead of the request clock.

## Known risks for the first real run
1. DRF serializer or view wiring errors that static checks cannot see.
2. `CREATE EXTENSION btree_gist` needs sufficient database privileges.
3. Behaviour differences between `MemoryStore` and `DjangoStore` (decimal scale, null ordering).
4. Dependency version ranges in `requirements.txt` are untested.
5. DRF may type, trim or reject input differently from the harness; the frontend's error display depends on the
   documented error envelope.
6. Decimal scale from PostgreSQL differs from the memory store (the frontend formats strings and does not assume scale).
