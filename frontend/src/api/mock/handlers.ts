/** Mock route table. Paths and permissions mirror fleet/api/routes.py; no endpoint exists here that the backend lacks. */
import { ApiError } from '../transport';
import * as an from './analytics';
import { addDays, iso, type Db, type Row } from './db';
import { has, permissionsFor } from './permissions';
import * as R from './rules';

export interface Ctx { db: Db; now: number; user: Row; id: number; body: Record<string, any>; query: Record<string, string> }
export interface Route { method: string; path: string; permission: string; schema?: string; status?: number; run: (c: Ctx) => unknown }

const today = (c: Ctx) => new Date(c.now).toISOString().slice(0, 10);
const stamp = (c: Ctx) => iso(c.now);

// ---- listing (mirrors fleet/api/listing.py) --------------------------------
interface ListSpec { filters?: string[]; search?: string[]; ordering?: string[]; scope?: (c: Ctx) => (r: Row) => boolean; view?: (c: Ctx, r: Row) => unknown }
const NUMERIC = ['odometer_km', 'capacity_kg', 'cost', 'total_cost', 'amount'];

function listing(table: string, spec: ListSpec) {
  return (c: Ctx) => {
    const { page = '1', page_size = '20', ordering = '-id', search, ...filters } = c.query;
    for (const name of Object.keys(filters)) if (!spec.filters?.includes(name)) throw R.invalid('Invalid query parameters.', { [name]: ['Unknown query parameter.'] });
    if (search !== undefined && !spec.search) throw R.invalid('Invalid query parameters.', { search: ['Unknown query parameter.'] });
    const p = Number(page), size = Number(page_size);
    if (!Number.isInteger(p) || !Number.isInteger(size) || p < 1 || size < 1 || size > 100) throw R.invalid('page must be >= 1 and page_size 1-100.');
    const field = ordering.replace(/^-/, '');
    if (ordering !== '-id' && !['id', ...(spec.ordering ?? [])].includes(field)) throw R.invalid('Unsupported ordering.', { ordering: ['Not supported.'] });
    const scope = spec.scope?.(c);
    let rows = c.db.select(table, (r) => (!scope || scope(r)) && Object.entries(filters).every(([k, v]) => {
      if (k === 'start_from') return r.planned_start.slice(0, 10) >= v;
      if (k === 'start_to') return r.planned_start.slice(0, 10) <= v;
      if (k === 'license_expires_before') return r.license_expiry < v;
      return String(r[k]) === v;
    }));
    if (search) rows = rows.filter((r) => spec.search!.some((f) => String(r[f] ?? '').toLowerCase().includes(search.toLowerCase())));
    const key = (r: Row) => (r[field] == null ? null : NUMERIC.includes(field) ? Number(r[field]) : r[field]);
    rows = [...rows].sort((a, b) => {
      const x = key(a), y = key(b);
      const order = x === y ? a.id - b.id : x === null ? -1 : y === null ? 1 : x < y ? -1 : 1;
      return ordering.startsWith('-') ? -order : order;
    });
    const slice = rows.slice((p - 1) * size, p * size);
    return { count: rows.length, page: p, page_size: size, results: spec.view ? slice.map((r) => spec.view!(c, r)) : slice };
  };
}

// ---- driver scoping ---------------------------------------------------------
const ownDriver = (c: Ctx): Row | null => (c.user.role === 'driver' ? c.db.select('drivers', (d) => d.user_id === c.user.id)[0] ?? ({ id: -1 } as Row) : null);
const ownTripRows = (c: Ctx) => { const me = ownDriver(c); return (r: Row) => !me || r.driver_id === me.id; };
const ownByTrip = (c: Ctx) => {
  const me = ownDriver(c);
  const ids = new Set(me ? c.db.select('trips', (t) => t.driver_id === me.id).map((t) => t.id) : []);
  return (r: Row) => !me || ids.has(r.trip_id);
};
const sees = (c: Ctx, i: Row) => { const me = ownDriver(c); return !me || i.driver_id === me.id || i.reported_by_id === c.user.id; };

function getTrip(c: Ctx, id: number) {
  const trip = c.db.must('trips', id, 'Trip');
  if (!ownTripRows(c)(trip)) throw new ApiError(404, 'not_found', `Trip ${id} was not found.`);
  return trip;
}
function getDelivery(c: Ctx, id: number) {
  const delivery = c.db.must('deliveries', id, 'Delivery');
  if (!ownByTrip(c)(delivery)) throw new ApiError(404, 'not_found', `Delivery ${id} was not found.`);
  return delivery;
}
function getIncident(c: Ctx, id: number) {
  const incident = c.db.must('incidents', id, 'Incident');
  if (!sees(c, incident)) throw new ApiError(404, 'not_found', `Incident ${id} was not found.`);
  return incident;
}

// ---- vehicles and drivers ---------------------------------------------------
function setVehicle(c: Ctx, v: Row, status: string, reason: string) {
  if (v.status === status) return v;
  c.db.insert('vehicle_status_history', { vehicle_id: v.id, from_status: v.status, to_status: status, reason, changed_by_id: c.user.id, changed_at: stamp(c) });
  v.status = status;
  return v;
}
const plate = (v: string) => v.toUpperCase().replace(/\s+/g, '');
const driverView = (c: Ctx, d: Row) => {
  const active = c.db.select('trips', (t) => t.driver_id === d.id && R.ACTIVE.includes(t.status))[0];
  const state = R.licenseState(d.license_expiry, today(c));
  return { ...d, license_state: state, availability: active ? 'on_trip' : d.employment_status !== 'active' || state === 'expired' ? 'unavailable' : 'available', active_trip_id: active?.id ?? null };
};
function checkDriverFields(c: Ctx, data: Record<string, any>, except?: number) {
  for (const [field, label] of [['employee_code', 'Employee code'], ['license_number', 'Licence number']] as const) {
    if (data[field] !== undefined) { data[field] = String(data[field]).trim().toUpperCase(); c.db.unique('drivers', field, data[field], label, except); }
  }
  if (data.user_id != null) {
    if (c.db.must('users', data.user_id, 'User').role !== 'driver') throw R.invalid('Linked user must have the driver role.', { user_id: ['Not a driver.'] });
    c.db.unique('drivers', 'user_id', data.user_id, 'Linked user', except);
  }
}

// ---- trips and deliveries ---------------------------------------------------
function move(c: Ctx, trip: Row, status: string, note: string, changes: Record<string, unknown> = {}) {
  R.transition(R.TRIP_MOVES, trip.status, status, 'Trip');
  c.db.insert('trip_events', { trip_id: trip.id, from_status: trip.status, to_status: status, note: note ?? '', actor_id: c.user.id, created_at: stamp(c) });
  return Object.assign(trip, changes, { status });
}
function requireClear(c: Ctx, trip: Row, forDispatch: boolean) {
  const found = R.blockers(c.db, trip, forDispatch, c.now);
  if (found.length) throw R.rule('The vehicle and driver cannot take this trip.', 'assignment_blocked', { blockers: found });
}
function window_(data: Record<string, any>) {
  if (Date.parse(data.planned_end) <= Date.parse(data.planned_start)) throw R.invalid('Planned end must be after planned start.', { planned_end: ['Too early.'] });
}
function deliveryMove(c: Ctx, d: Row, status: string, note: string, changes: Record<string, unknown> = {}) {
  c.db.insert('delivery_events', { delivery_id: d.id, from_status: d.status, to_status: status, note, actor_id: c.user.id, created_at: stamp(c) });
  return Object.assign(d, changes, { status });
}
function addDelivery(c: Ctx, trip: Row, values: Record<string, any>) {
  if (!['draft', 'scheduled'].includes(trip.status)) throw R.rule('Deliveries can only be added to draft or scheduled trips.');
  if (trip.vehicle_id) {
    const v = c.db.find('vehicles', trip.vehicle_id)!, total = R.loadKg(c.db, trip.id) + Number(values.weight_kg);
    if (total > Number(v.capacity_kg)) throw R.rule(`Load ${total} kg exceeds capacity ${v.capacity_kg} kg.`, 'over_capacity');
  }
  const reference = String(values.reference).trim().toUpperCase();
  c.db.unique('deliveries', 'reference', reference, 'Delivery reference');
  const d = c.db.insert('deliveries', { redelivery_of_id: null, ...values, reference, quantity: Number(values.quantity), weight_kg: String(values.weight_kg), trip_id: trip.id, status: 'pending', delivered_quantity: 0, is_delayed: false, outcome_reason: null, delivered_at: null, created_at: stamp(c) });
  c.db.insert('delivery_events', { delivery_id: d.id, from_status: null, to_status: 'pending', note: 'Delivery created', actor_id: c.user.id, created_at: stamp(c) });
  return d;
}
function outcome(c: Ctx) {
  const d = getDelivery(c, c.id), trip = c.db.find('trips', d.trip_id)!;
  const { outcome: kind, delivered_quantity: given, reason, proof } = c.body;
  if (d.status !== 'pending') throw R.conflict('An outcome was already recorded for this delivery.');
  if (!['in_transit', 'delayed'].includes(trip.status) || !trip.actual_start) throw R.rule('Outcomes can only be recorded after the trip has departed.', 'not_departed');
  let quantity = 0;
  if (kind === 'delivered') {
    quantity = d.quantity;
    if (given != null && Number(given) !== quantity) throw R.invalid('A full delivery must cover the whole quantity.', { delivered_quantity: [`Expected ${quantity}.`] });
  } else if (kind === 'partial') {
    quantity = Number(given);
    if (!(quantity > 0 && quantity < d.quantity)) throw R.invalid('Partial quantity must be between 1 and quantity - 1.', { delivered_quantity: ['Out of range.'] });
  } else if (kind === 'failed') {
    if (Number(given ?? 0) !== 0 || proof) throw R.invalid('A failed delivery has no delivered quantity or proof.');
  } else throw R.invalid('Unknown outcome.', { outcome: ['Use delivered, partial or failed.'] });
  if (kind !== 'delivered' && !String(reason ?? '').trim()) throw R.invalid('A reason is required.', { reason: ['Required.'] });
  if (kind !== 'failed') {
    if (!proof) throw R.invalid('Proof of delivery is required.', { proof: ['Required.'] });
    c.db.insert('delivery_proofs', { note: '', ...proof, delivery_id: d.id, recorded_by_id: c.user.id, recorded_at: stamp(c) });
  }
  return deliveryMove(c, d, kind, reason ?? 'Delivered in full', { delivered_quantity: quantity, outcome_reason: reason ?? null, delivered_at: quantity ? stamp(c) : null, is_delayed: d.is_delayed || c.now > Date.parse(trip.planned_end) });
}

// ---- maintenance, incidents, alerts -----------------------------------------
const scheduleView = (c: Ctx, s: Row) => {
  const reasons = R.overdueReasons(s, Number(c.db.find('vehicles', s.vehicle_id)!.odometer_km), today(c));
  return { ...s, is_overdue: reasons.length > 0, overdue_reasons: reasons };
};
function orderMove(c: Ctx, status: string) {
  const order = c.db.must('work_orders', c.id, 'Work order');
  R.transition(R.ORDER_MOVES, order.status, status, 'Work order');
  return order;
}
function release(c: Ctx, vehicleId: number, reason: string) {
  const v = c.db.find('vehicles', vehicleId)!;
  if (v.status === 'in_maintenance' && !c.db.select('work_orders', (w) => w.vehicle_id === vehicleId && w.status === 'in_progress').length) setVehicle(c, v, 'available', reason);
}
export function refreshAlerts(c: Pick<Ctx, 'db' | 'now'>) {
  const day = new Date(c.now).toISOString().slice(0, 10);
  const current = new Map<string, Record<string, unknown>>();
  const add = (dedup_key: string, kind: string, severity: string, entity_type: string, entity_id: number, message: string) => current.set(dedup_key, { dedup_key, kind, severity, entity_type, entity_id, message });
  for (const d of c.db.select('drivers', (r) => r.employment_status !== 'terminated' && r.license_expiry <= addDays(day, 30))) {
    const expired = d.license_expiry < day, kind = expired ? 'license_expired' : 'license_expiring';
    add(`${kind}:driver:${d.id}`, kind, expired ? 'critical' : 'warning', 'driver', d.id, `Licence of ${d.full_name} ${expired ? 'expired' : 'expires'} ${d.license_expiry}.`);
  }
  for (const s of c.db.select('maintenance_schedules', (r) => r.is_active)) {
    const v = c.db.find('vehicles', s.vehicle_id)!, reasons = R.overdueReasons(s, Number(v.odometer_km), day);
    if (reasons.length && v.status !== 'retired') add(`maintenance:schedule:${s.id}`, 'maintenance_overdue', 'critical', 'vehicle', v.id, `${v.registration_number}: '${s.name}' overdue (${reasons.join(', ')}).`);
  }
  for (const t of c.db.select('trips', (r) => R.RESERVING.includes(r.status))) {
    const why = t.status === 'delayed' ? 'is marked delayed' : ['scheduled', 'dispatched'].includes(t.status) && Date.parse(t.planned_start) < c.now ? 'has not departed by its planned start' : Date.parse(t.planned_end) < c.now ? 'is past its planned end' : null;
    if (why) add(`delay:trip:${t.id}`, 'trip_delayed', 'warning', 'trip', t.id, `Trip ${t.reference} ${why}.`);
  }
  const existing = new Map(c.db.select('alerts', (a) => a.status !== 'resolved').map((a) => [a.dedup_key, a]));
  let created = 0, resolved = 0;
  for (const [key, a] of current) if (!existing.has(key)) { c.db.insert('alerts', { ...a, status: 'active', acknowledged_by_id: null, created_at: iso(c.now), resolved_at: null }); created += 1; }
  for (const [key, a] of existing) if (!current.has(key)) { Object.assign(a, { status: 'resolved', resolved_at: iso(c.now) }); resolved += 1; }
  return { created, resolved, open: current.size };
}

const r = (method: string, path: string, permission: string, run: Route['run'], schema?: string, status?: number): Route => ({ method, path, permission, run, schema, status });
const ANY = 'authenticated';
const sorted = (rows: Row[]) => [...rows].sort((a, b) => a.id - b.id);

export const ROUTES: Route[] = [
  r('GET', 'auth/me', ANY, (c) => ({ ...c.user, permissions: permissionsFor(c.user.role) })),
  r('PATCH', 'auth/me', ANY, (c) => Object.assign(c.user, { full_name: String(c.body.full_name).trim() }), 'Profile'),
  r('GET', 'auth/me/driver', ANY, (c) => {
    const d = c.db.select('drivers', (x) => x.user_id === c.user.id)[0];
    if (!d) throw new ApiError(404, 'not_found', 'No driver profile is linked to this account.');
    return driverView(c, d);
  }),
  r('GET', 'users', 'users.manage', listing('users', { filters: ['role', 'is_active'], search: ['email', 'full_name'], ordering: ['email', 'full_name', 'created_at'] })),
  r('GET', 'users/assignees', 'users.lookup', (c) => c.db.select('users', (u) => u.is_active).map(({ id, full_name, role }) => ({ id, full_name, role })).sort((a, b) => a.full_name.localeCompare(b.full_name))),
  r('GET', 'users/:id', 'users.manage', (c) => c.db.must('users', c.id, 'User')),
  r('PATCH', 'users/:id', 'users.manage', (c) => {
    const u = c.db.must('users', c.id, 'User');
    const losing = u.role === 'administrator' && ((c.body.role ?? 'administrator') !== 'administrator' || c.body.is_active === false);
    if (losing && u.id === c.user.id) throw R.rule('Administrators cannot demote or deactivate themselves.');
    const revoke = c.body.is_active === false || (c.body.role && c.body.role !== u.role);
    Object.assign(u, c.body);
    if (revoke) c.db.state.versions[u.id] = (c.db.state.versions[u.id] ?? 1) + 1;
    return u;
  }, 'UserUpdate'),

  r('GET', 'vehicles', 'vehicles.read', listing('vehicles', { filters: ['status', 'vehicle_type'], search: ['registration_number', 'make', 'model'], ordering: ['registration_number', 'odometer_km', 'capacity_kg', 'acquisition_date'] })),
  r('POST', 'vehicles', 'vehicles.write', (c) => {
    const registration_number = plate(c.body.registration_number);
    c.db.unique('vehicles', 'registration_number', registration_number, 'Registration number');
    if (c.body.acquisition_date > today(c)) throw R.invalid('Acquisition date cannot be in the future.', { acquisition_date: ['Future date.'] });
    const v = c.db.insert('vehicles', { ...c.body, registration_number, year: Number(c.body.year), status: 'available', created_at: stamp(c) });
    c.db.insert('vehicle_status_history', { vehicle_id: v.id, from_status: null, to_status: 'available', reason: 'Vehicle registered', changed_by_id: c.user.id, changed_at: stamp(c) });
    return v;
  }, 'Vehicle', 201),
  r('GET', 'vehicles/:id', 'vehicles.read', (c) => c.db.must('vehicles', c.id, 'Vehicle')),
  r('PATCH', 'vehicles/:id', 'vehicles.write', (c) => {
    const v = c.db.must('vehicles', c.id, 'Vehicle'), changes = { ...c.body };
    if (changes.registration_number) { changes.registration_number = plate(changes.registration_number); c.db.unique('vehicles', 'registration_number', changes.registration_number, 'Registration number', v.id); }
    if (changes.odometer_km !== undefined && Number(changes.odometer_km) < Number(v.odometer_km)) throw R.rule('Odometer cannot decrease.', 'odometer_regression');
    if (('capacity_kg' in changes || 'vehicle_type' in changes) && c.db.select('trips', (t) => t.vehicle_id === v.id && R.RESERVING.includes(t.status)).length) {
      throw R.conflict('Capacity and type are locked while the vehicle has scheduled or active trips.');
    }
    return Object.assign(v, changes);
  }, 'VehicleUpdate'),
  r('POST', 'vehicles/:id/status', 'vehicles.status', (c) => {
    const v = c.db.must('vehicles', c.id, 'Vehicle'), { status, reason } = c.body;
    R.transition(R.VEHICLE_MOVES, v.status, status, 'Vehicle');
    if (status === 'available' && c.db.select('work_orders', (w) => w.vehicle_id === v.id && w.status === 'in_progress').length) throw R.conflict('Complete or cancel the in-progress work order first.');
    if (status === 'retired' && c.db.select('trips', (t) => t.vehicle_id === v.id && R.RESERVING.includes(t.status)).length) throw R.conflict("Reassign or cancel the vehicle's scheduled trips before retiring it.");
    return setVehicle(c, v, status, reason);
  }, 'VehicleStatus'),
  r('GET', 'vehicles/:id/history', 'vehicles.read', (c) => { c.db.must('vehicles', c.id, 'Vehicle'); return sorted(c.db.select('vehicle_status_history', (h) => h.vehicle_id === c.id)); }),
  r('GET', 'vehicles/:id/fuel-efficiency', 'vehicles.read', (c) => { c.db.must('vehicles', c.id, 'Vehicle'); return { vehicle_id: c.id, ...R.fuelEfficiency(c.db.select('fuel_records', (f) => f.vehicle_id === c.id)) }; }),

  r('GET', 'drivers', 'drivers.read', listing('drivers', { filters: ['employment_status', 'license_class', 'license_expires_before'], search: ['full_name', 'employee_code', 'license_number'], ordering: ['full_name', 'license_expiry'], view: driverView })),
  r('POST', 'drivers', 'drivers.write', (c) => {
    const data: Record<string, any> = { user_id: null, employment_status: 'active', ...c.body };
    checkDriverFields(c, data);
    return c.db.insert('drivers', { ...data, created_at: stamp(c) });
  }, 'Driver', 201),
  r('GET', 'drivers/:id', 'drivers.read', (c) => driverView(c, c.db.must('drivers', c.id, 'Driver'))),
  r('PATCH', 'drivers/:id', 'drivers.write', (c) => {
    const d = c.db.must('drivers', c.id, 'Driver'), data = { ...c.body };
    checkDriverFields(c, data, d.id);
    if (data.employment_status === 'terminated' && c.db.select('trips', (t) => t.driver_id === d.id && R.RESERVING.includes(t.status)).length) throw R.conflict("Reassign or cancel the driver's trips before termination.");
    return Object.assign(d, data);
  }, 'DriverUpdate'),

  r('GET', 'trips', 'trips.read', listing('trips', { filters: ['status', 'vehicle_id', 'driver_id', 'start_from', 'start_to'], search: ['reference', 'origin', 'destination'], ordering: ['planned_start', 'reference', 'status'], scope: ownTripRows })),
  r('POST', 'trips', 'trips.plan', (c) => {
    const reference = String(c.body.reference).trim().toUpperCase();
    c.db.unique('trips', 'reference', reference, 'Trip reference');
    window_(c.body);
    if (c.body.vehicle_id) c.db.must('vehicles', c.body.vehicle_id, 'Vehicle');
    if (c.body.driver_id) c.db.must('drivers', c.body.driver_id, 'Driver');
    const t = c.db.insert('trips', { vehicle_id: null, driver_id: null, ...c.body, reference, status: 'draft', actual_start: null, actual_end: null, start_odometer_km: null, end_odometer_km: null, revised_eta: null, was_delayed: false, cancellation_reason: null, created_by_id: c.user.id, created_at: stamp(c) });
    c.db.insert('trip_events', { trip_id: t.id, from_status: null, to_status: 'draft', note: 'Trip created', actor_id: c.user.id, created_at: stamp(c) });
    return t;
  }, 'Trip', 201),
  r('GET', 'trips/:id', 'trips.read', (c) => { const t = getTrip(c, c.id); return { ...t, load_kg: R.dec(R.loadKg(c.db, t.id)), deliveries: sorted(c.db.select('deliveries', (d) => d.trip_id === t.id)), history: sorted(c.db.select('trip_events', (e) => e.trip_id === t.id)) }; }),
  r('PATCH', 'trips/:id', 'trips.plan', (c) => {
    const t = getTrip(c, c.id);
    if (!['draft', 'scheduled'].includes(t.status)) throw R.rule(`A ${t.status} trip cannot be edited.`);
    const merged = { ...t, ...c.body } as Row;
    window_(merged);
    if (t.status === 'scheduled') requireClear(c, merged, false);
    return Object.assign(t, c.body);
  }, 'TripUpdate'),
  r('GET', 'trips/:id/readiness', 'trips.read', (c) => {
    const t = getTrip(c, c.id), applicable = ['draft', 'scheduled'].includes(t.status), found = applicable ? R.blockers(c.db, t, true, c.now) : [];
    return { trip_id: t.id, status: t.status, applicable, ready: applicable && !found.length, blockers: found };
  }),
  r('GET', 'trips/:id/assignment-options', 'trips.plan', (c) => {
    const t = getTrip(c, c.id);
    return {
      vehicles: c.db.select('vehicles', (v) => ['available', 'on_trip', 'in_maintenance'].includes(v.status)).map((v) => {
        const found = R.blockers(c.db, { ...t, vehicle_id: v.id, driver_id: null }, false, c.now).filter((b) => b.code !== 'driver_missing');
        return { id: v.id, registration_number: v.registration_number, eligible: !found.length, blockers: found };
      }),
      drivers: c.db.select('drivers', (d) => d.employment_status === 'active').map((d) => {
        const found = R.blockers(c.db, { ...t, driver_id: d.id }, false, c.now).filter((b) => /^(driver_|license_)/.test(b.code) && b.code !== 'driver_missing');
        return { id: d.id, full_name: d.full_name, eligible: !found.length, blockers: found };
      }),
    };
  }),
  r('POST', 'trips/:id/schedule', 'trips.plan', (c) => {
    const t = getTrip(c, c.id);
    R.transition(R.TRIP_MOVES, t.status, 'scheduled', 'Trip');
    if (Date.parse(t.planned_end) <= c.now) throw R.rule('The planned window is already in the past.');
    requireClear(c, t, false);
    return move(c, t, 'scheduled', c.body.note);
  }, 'Note'),
  r('POST', 'trips/:id/unschedule', 'trips.plan', (c) => move(c, getTrip(c, c.id), 'draft', c.body.note), 'Note'),
  r('POST', 'trips/:id/dispatch', 'trips.plan', (c) => {
    const t = getTrip(c, c.id);
    R.transition(R.TRIP_MOVES, t.status, 'dispatched', 'Trip');
    requireClear(c, t, true);
    const v = c.db.find('vehicles', t.vehicle_id)!;
    setVehicle(c, v, 'on_trip', `Dispatched on ${t.reference}`);
    return move(c, t, 'dispatched', c.body.note, { start_odometer_km: v.odometer_km });
  }, 'Note'),
  r('POST', 'trips/:id/start', 'trips.progress', (c) => {
    const t = getTrip(c, c.id);
    if (t.status !== 'dispatched') throw R.rule('Only a dispatched trip can be started.', 'invalid_transition');
    return move(c, t, 'in_transit', c.body.note, { actual_start: stamp(c) });
  }, 'Note'),
  r('POST', 'trips/:id/delay', 'trips.progress', (c) => {
    const t = getTrip(c, c.id);
    if (Date.parse(c.body.revised_eta) <= c.now) throw R.invalid('Revised ETA must be in the future.', { revised_eta: ['In the past.'] });
    return move(c, t, 'delayed', c.body.note, { revised_eta: c.body.revised_eta, was_delayed: true });
  }, 'Delay'),
  r('POST', 'trips/:id/resume', 'trips.progress', (c) => {
    const t = getTrip(c, c.id);
    if (t.status !== 'delayed') throw R.rule('Only a delayed trip can be resumed.', 'invalid_transition');
    return move(c, t, 'in_transit', c.body.note, { actual_start: t.actual_start ?? stamp(c) });
  }, 'Note'),
  r('POST', 'trips/:id/complete', 'trips.progress', (c) => {
    const t = getTrip(c, c.id), end = Number(c.body.end_odometer_km);
    R.transition(R.TRIP_MOVES, t.status, 'completed', 'Trip');
    if (!t.actual_start) throw R.rule('The trip has not departed.', 'not_departed');
    if (end < Number(t.start_odometer_km)) throw R.rule('End odometer is below the start reading.', 'odometer_regression');
    const pending = c.db.select('deliveries', (d) => d.trip_id === t.id && d.status === 'pending');
    if (pending.length) throw R.rule('Record an outcome for every delivery first.', 'deliveries_pending', { pending_deliveries: pending.map((d) => d.reference) });
    const v = c.db.find('vehicles', t.vehicle_id)!;
    v.odometer_km = R.dec(Math.max(Number(v.odometer_km), end), 1);
    setVehicle(c, v, 'available', `Completed ${t.reference}`);
    return move(c, t, 'completed', c.body.note, { actual_end: stamp(c), end_odometer_km: String(c.body.end_odometer_km), was_delayed: t.was_delayed || c.now > Date.parse(t.planned_end) });
  }, 'Complete'),
  r('POST', 'trips/:id/cancel', 'trips.plan', (c) => {
    const t = getTrip(c, c.id);
    R.transition(R.TRIP_MOVES, t.status, 'cancelled', 'Trip');
    for (const d of c.db.select('deliveries', (x) => x.trip_id === t.id && x.status === 'pending')) deliveryMove(c, d, 'cancelled', 'Trip cancelled', { outcome_reason: 'Trip cancelled' });
    if (R.ACTIVE.includes(t.status)) { const v = c.db.find('vehicles', t.vehicle_id)!; if (v.status === 'on_trip') setVehicle(c, v, 'available', `Cancelled ${t.reference}`); }
    return move(c, t, 'cancelled', c.body.reason, { cancellation_reason: c.body.reason, actual_end: t.actual_start ? stamp(c) : null });
  }, 'Reason'),
  r('GET', 'trips/:id/costs', 'expenses.read', (c) => {
    const t = getTrip(c, c.id);
    const fuel = R.sum(c.db.select('fuel_records', (f) => f.trip_id === t.id).map((f) => Number(f.total_cost)));
    const by: Record<string, number> = {};
    for (const e of c.db.select('trip_expenses', (x) => x.trip_id === t.id)) by[e.category] = (by[e.category] ?? 0) + Number(e.amount);
    const expense = R.sum(Object.values(by)), distance = t.end_odometer_km == null ? null : Number(t.end_odometer_km) - Number(t.start_odometer_km);
    return { trip_id: t.id, fuel_cost: R.money(fuel), expense_cost: R.money(expense), expenses_by_category: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, R.money(v)])), total_cost: R.money(fuel + expense), distance_km: distance === null ? null : R.dec(distance, 1), cost_per_km: distance ? R.money((fuel + expense) / distance) : null };
  }),

  r('GET', 'deliveries', 'deliveries.read', listing('deliveries', { filters: ['status', 'trip_id', 'is_delayed'], search: ['reference', 'recipient_name', 'address'], ordering: ['reference', 'delivered_at', 'created_at'], scope: ownByTrip })),
  r('POST', 'deliveries', 'deliveries.manage', (c) => { const { trip_id, ...values } = c.body; return addDelivery(c, getTrip(c, trip_id), values); }, 'Delivery', 201),
  r('GET', 'deliveries/:id', 'deliveries.read', (c) => { const d = getDelivery(c, c.id); return { ...d, proof: c.db.select('delivery_proofs', (p) => p.delivery_id === d.id)[0] ?? null, history: sorted(c.db.select('delivery_events', (e) => e.delivery_id === d.id)) }; }),
  r('POST', 'deliveries/:id/outcome', 'deliveries.record', outcome, 'Outcome'),
  r('POST', 'deliveries/:id/delay', 'deliveries.record', (c) => {
    const d = getDelivery(c, c.id);
    if (d.status !== 'pending') throw R.rule('Only pending deliveries can be flagged as delayed.');
    c.db.insert('delivery_events', { delivery_id: d.id, from_status: 'pending', to_status: 'pending', note: `Delayed: ${c.body.reason}`, actor_id: c.user.id, created_at: stamp(c) });
    return Object.assign(d, { is_delayed: true, outcome_reason: c.body.reason });
  }, 'Reason'),
  r('POST', 'deliveries/:id/cancel', 'deliveries.manage', (c) => {
    const d = getDelivery(c, c.id), t = c.db.find('trips', d.trip_id)!;
    if (d.status !== 'pending' || !['draft', 'scheduled'].includes(t.status)) throw R.rule('Only pending deliveries on unstarted trips can be cancelled.');
    return deliveryMove(c, d, 'cancelled', 'Cancelled before departure', { outcome_reason: 'Cancelled before departure' });
  }),
  r('POST', 'deliveries/:id/redeliver', 'deliveries.manage', (c) => {
    const s = getDelivery(c, c.id);
    if (!['failed', 'partial', 'cancelled'].includes(s.status)) throw R.rule('Only failed, partial or cancelled deliveries can be re-delivered.');
    if (c.db.select('deliveries', (d) => d.redelivery_of_id === s.id).length) throw R.conflict('A re-delivery already exists for this delivery.');
    const remaining = s.quantity - s.delivered_quantity;
    return addDelivery(c, getTrip(c, c.body.trip_id), { recipient_name: s.recipient_name, recipient_contact: s.recipient_contact, address: s.address, reference: c.body.reference, quantity: remaining, weight_kg: R.money(Math.max((Number(s.weight_kg) * remaining) / s.quantity, 0.01)), redelivery_of_id: s.id });
  }, 'Redeliver', 201),

  r('GET', 'maintenance/schedules', 'maintenance.read', listing('maintenance_schedules', { filters: ['vehicle_id', 'is_active'], search: ['name'], ordering: ['next_due_date', 'name'], view: scheduleView })),
  r('POST', 'maintenance/schedules', 'maintenance.write', (c) => {
    const v = c.db.must('vehicles', c.body.vehicle_id, 'Vehicle');
    const d: Record<string, any> = { interval_days: null, interval_km: null, next_due_date: null, next_due_km: null, ...c.body };
    if (d.interval_days == null && d.interval_km == null) throw R.invalid('Provide interval_days or interval_km.', { interval_days: ['Required.'] });
    if (!d.next_due_date && d.interval_days) d.next_due_date = addDays(today(c), Number(d.interval_days));
    if (d.next_due_km == null && d.interval_km) d.next_due_km = R.dec(Number(v.odometer_km) + Number(d.interval_km), 1);
    if (c.db.select('maintenance_schedules', (s) => s.vehicle_id === v.id && s.name === d.name).length) throw R.conflict('This vehicle already has a schedule with that name.', 'duplicate');
    return c.db.insert('maintenance_schedules', { ...d, is_active: true });
  }, 'Schedule', 201),
  r('PATCH', 'maintenance/schedules/:id', 'maintenance.write', (c) => Object.assign(c.db.must('maintenance_schedules', c.id, 'Schedule'), c.body), 'ScheduleUpdate'),
  r('GET', 'maintenance/work-orders', 'maintenance.read', listing('work_orders', { filters: ['status', 'kind', 'vehicle_id'], search: ['description'], ordering: ['scheduled_for', 'cost', 'created_at'] })),
  r('POST', 'maintenance/work-orders', 'maintenance.write', (c) => {
    const { vehicle_id, schedule_id = null, defect_ids = [], ...rest } = c.body;
    c.db.must('vehicles', vehicle_id, 'Vehicle');
    if (schedule_id && c.db.must('maintenance_schedules', schedule_id, 'Schedule').vehicle_id !== vehicle_id) throw R.invalid('Schedule belongs to another vehicle.', { schedule_id: ['Mismatch.'] });
    const defects = (defect_ids as number[]).map((id) => c.db.must('defects', id, 'Defect'));
    if (defects.some((d) => d.vehicle_id !== vehicle_id || d.status !== 'open')) throw R.invalid('Defects must be open and belong to the vehicle.', { defect_ids: ['Invalid.'] });
    const order = c.db.insert('work_orders', { ...rest, vehicle_id, schedule_id, status: 'open', started_at: null, completed_at: null, cost: null, service_notes: null, created_by_id: c.user.id, created_at: stamp(c) });
    for (const d of defects) Object.assign(d, { status: 'in_repair', work_order_id: order.id });
    return order;
  }, 'WorkOrder', 201),
  r('GET', 'maintenance/work-orders/:id', 'maintenance.read', (c) => c.db.must('work_orders', c.id, 'Work order')),
  r('POST', 'maintenance/work-orders/:id/start', 'maintenance.write', (c) => {
    const o = orderMove(c, 'in_progress'), v = c.db.find('vehicles', o.vehicle_id)!;
    if (['on_trip', 'retired'].includes(v.status)) throw R.conflict(`Work cannot start while the vehicle is '${v.status}'.`);
    setVehicle(c, v, 'in_maintenance', `Work order #${o.id} started`);
    return Object.assign(o, { status: 'in_progress', started_at: stamp(c) });
  }),
  r('POST', 'maintenance/work-orders/:id/complete', 'maintenance.write', (c) => {
    const o = orderMove(c, 'completed');
    Object.assign(o, { status: 'completed', completed_at: stamp(c), cost: R.money(Number(c.body.cost)), service_notes: c.body.service_notes });
    for (const d of c.db.select('defects', (x) => x.work_order_id === o.id && x.status === 'in_repair')) Object.assign(d, { status: 'resolved', resolved_at: stamp(c) });
    if (o.schedule_id) {
      const s = c.db.find('maintenance_schedules', o.schedule_id)!, v = c.db.find('vehicles', o.vehicle_id)!;
      if (s.interval_days) s.next_due_date = addDays(today(c), s.interval_days);
      if (s.interval_km) s.next_due_km = R.dec(Number(v.odometer_km) + s.interval_km, 1);
    }
    release(c, o.vehicle_id, `Work order #${o.id} completed`);
    return o;
  }, 'WorkOrderComplete'),
  r('POST', 'maintenance/work-orders/:id/cancel', 'maintenance.write', (c) => {
    const o = orderMove(c, 'cancelled');
    Object.assign(o, { status: 'cancelled', service_notes: c.body.reason });
    for (const d of c.db.select('defects', (x) => x.work_order_id === o.id && x.status === 'in_repair')) Object.assign(d, { status: 'open', work_order_id: null });
    release(c, o.vehicle_id, `Work order #${o.id} cancelled`);
    return o;
  }, 'Reason'),

  r('GET', 'defects', 'defects.read', listing('defects', { filters: ['status', 'severity', 'vehicle_id'], search: ['description'], ordering: ['created_at'], scope: (c) => (d) => c.user.role !== 'driver' || d.reported_by_id === c.user.id })),
  r('POST', 'defects', 'defects.report', (c) => {
    c.db.must('vehicles', c.body.vehicle_id, 'Vehicle');
    const me = ownDriver(c);
    if (me && !c.db.select('trips', (t) => t.driver_id === me.id && t.vehicle_id === c.body.vehicle_id).length) throw new ApiError(403, 'permission_denied', 'Drivers can only report defects on vehicles from their trips.');
    return c.db.insert('defects', { ...c.body, reported_by_id: c.user.id, status: 'open', work_order_id: null, created_at: stamp(c), resolved_at: null });
  }, 'Defect', 201),
  r('POST', 'defects/:id/dismiss', 'maintenance.write', (c) => {
    const d = c.db.must('defects', c.id, 'Defect');
    if (d.status !== 'open') throw R.rule('Only open defects can be dismissed.');
    return Object.assign(d, { status: 'dismissed', resolved_at: stamp(c) });
  }),

  r('GET', 'fuel', 'fuel.read', listing('fuel_records', { filters: ['vehicle_id', 'trip_id', 'driver_id'], search: ['station', 'receipt_reference'], ordering: ['filled_at', 'total_cost', 'odometer_km'], scope: ownTripRows })),
  r('POST', 'fuel', 'fuel.write', (c) => {
    const b = c.body, v = c.db.must('vehicles', b.vehicle_id, 'Vehicle');
    if (c.user.role === 'driver' && !b.trip_id) throw new ApiError(403, 'permission_denied', 'Drivers must reference one of their own trips.');
    const t = b.trip_id ? getTrip(c, b.trip_id) : null;
    if (t && t.vehicle_id !== v.id) throw R.invalid('Trip used a different vehicle.', { trip_id: ['Mismatch.'] });
    if (Date.parse(b.filled_at) > c.now) throw R.invalid('Fill time cannot be in the future.', { filled_at: ['Future.'] });
    const mine = c.db.select('fuel_records', (f) => f.vehicle_id === v.id);
    if (mine.some((f) => f.receipt_reference === b.receipt_reference)) throw R.conflict('This receipt was already recorded for the vehicle.', 'duplicate');
    const clash = mine.find((f) => (Date.parse(f.filled_at) < Date.parse(b.filled_at) && Number(f.odometer_km) > Number(b.odometer_km)) || (Date.parse(f.filled_at) > Date.parse(b.filled_at) && Number(f.odometer_km) < Number(b.odometer_km)));
    if (clash) throw R.rule('Odometer reading is inconsistent with other fuel records.', 'odometer_regression', { conflicting_record_id: clash.id });
    const record = c.db.insert('fuel_records', { ...b, trip_id: t?.id ?? null, driver_id: t?.driver_id ?? null, total_cost: R.money(Number(b.total_cost)), created_by_id: c.user.id });
    if (Number(b.odometer_km) > Number(v.odometer_km)) v.odometer_km = String(b.odometer_km);
    return record;
  }, 'Fuel', 201),
  r('GET', 'expenses', 'expenses.read', listing('trip_expenses', { filters: ['trip_id', 'category'], search: ['description'], ordering: ['incurred_at', 'amount'], scope: ownByTrip })),
  r('POST', 'expenses', 'expenses.write', (c) => {
    const t = getTrip(c, c.body.trip_id);
    if (['draft', 'cancelled'].includes(t.status) && !t.actual_start) throw R.rule(`Expenses cannot be added to a ${t.status} trip that never departed.`);
    return c.db.insert('trip_expenses', { ...c.body, amount: R.money(Number(c.body.amount)), created_by_id: c.user.id });
  }, 'Expense', 201),

  r('GET', 'incidents', 'incidents.read', listing('incidents', { filters: ['status', 'severity', 'kind', 'vehicle_id', 'driver_id', 'trip_id'], search: ['reference', 'description'], ordering: ['occurred_at'], scope: (c) => (i) => sees(c, i) })),
  r('POST', 'incidents', 'incidents.report', (c) => {
    const b: Record<string, any> = { vehicle_id: null, driver_id: null, trip_id: null, ...c.body };
    if (Date.parse(b.occurred_at) > c.now) throw R.invalid('Incident time cannot be in the future.', { occurred_at: ['Future.'] });
    if (c.user.role === 'driver' && !b.trip_id) throw new ApiError(403, 'permission_denied', 'Drivers must reference one of their own trips.');
    if (b.trip_id) {
      const t = getTrip(c, b.trip_id);
      for (const key of ['vehicle_id', 'driver_id']) if (b[key] != null && b[key] !== t[key]) throw R.invalid('Does not match the trip.', { [key]: ['Mismatch.'] });
      b.vehicle_id = t.vehicle_id; b.driver_id = t.driver_id;
    }
    const i = c.db.insert('incidents', { ...b, reference: '', status: 'open', resolution: null, resolved_at: null, reported_by_id: c.user.id, created_at: stamp(c) });
    i.reference = `INC-${String(i.id).padStart(5, '0')}`;
    return i;
  }, 'Incident', 201),
  r('GET', 'incidents/:id', 'incidents.read', (c) => { const i = getIncident(c, c.id); return { ...i, actions: sorted(c.db.select('incident_actions', (a) => a.incident_id === i.id)) }; }),
  r('POST', 'incidents/:id/status', 'incidents.manage', (c) => {
    const i = getIncident(c, c.id), { status, resolution } = c.body;
    R.transition(R.INCIDENT_MOVES, i.status, status, 'Incident');
    if (status === 'resolved') {
      if (!String(resolution ?? '').trim()) throw R.invalid('A resolution is required.', { resolution: ['Required.'] });
      if (c.db.select('incident_actions', (a) => a.incident_id === i.id && a.status === 'open').length) throw R.rule('Complete all follow-up actions first.', 'actions_open');
      Object.assign(i, { resolution, resolved_at: stamp(c) });
    }
    return Object.assign(i, { status });
  }, 'IncidentStatus'),
  r('POST', 'incidents/:id/actions', 'incidents.manage', (c) => {
    const i = getIncident(c, c.id);
    if (i.status === 'resolved') throw R.rule('The incident is already resolved.');
    if (!c.db.must('users', c.body.assignee_id, 'User').is_active) throw R.invalid('Assignee is inactive.', { assignee_id: ['Inactive.'] });
    return c.db.insert('incident_actions', { ...c.body, incident_id: i.id, status: 'open', completion_note: null, completed_at: null });
  }, 'Action', 201),
  r('GET', 'actions/mine', 'actions.complete', listing('incident_actions', { filters: ['status'], ordering: ['due_date'], scope: (c) => (a) => a.assignee_id === c.user.id })),
  r('POST', 'actions/:id/complete', 'actions.complete', (c) => {
    const a = c.db.must('incident_actions', c.id, 'Action');
    if (a.assignee_id !== c.user.id && !has(c.user.role, 'incidents.manage')) throw new ApiError(403, 'permission_denied', 'Only the assignee or an incident manager can complete this action.');
    if (a.status === 'done') throw R.conflict('Action is already complete.');
    return Object.assign(a, { status: 'done', completion_note: c.body.note, completed_at: stamp(c) });
  }, 'ActionComplete'),

  r('GET', 'alerts', 'alerts.read', listing('alerts', { filters: ['status', 'kind', 'severity', 'entity_type'], search: ['message'], ordering: ['created_at'] })),
  r('POST', 'alerts/refresh', 'alerts.manage', refreshAlerts),
  r('POST', 'alerts/:id/acknowledge', 'alerts.manage', (c) => {
    const a = c.db.must('alerts', c.id, 'Alert');
    if (a.status !== 'active') throw R.rule('Only active alerts can be acknowledged.');
    return Object.assign(a, { status: 'acknowledged', acknowledged_by_id: c.user.id });
  }),

  r('GET', 'analytics/dashboard', 'analytics.operations', (c) => an.dashboard(c.db)),
  ...([['fleet-utilization', 'analytics.fleet'], ['availability', 'analytics.fleet'], ['trips', 'analytics.operations'], ['deliveries', 'analytics.operations'], ['fuel', 'analytics.fleet'], ['maintenance', 'analytics.maintenance'], ['drivers', 'analytics.operations']] as const)
    .map(([name, permission]) => r('GET', `analytics/${name}`, permission, (c) => an.report(c.db, name, c.now, c.query))),
];
