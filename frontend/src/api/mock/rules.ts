/** TypeScript port of the parts of fleet/core/rules.py that the mock needs. Demo behaviour only. */
import { ApiError, } from '../transport';
import { addDays, type Db, type Row } from './db';

export const ACTIVE = ['dispatched', 'in_transit', 'delayed'];
export const RESERVING = ['scheduled', ...ACTIVE];
export const TRIP_MOVES: Record<string, string[]> = {
  draft: ['scheduled', 'cancelled'], scheduled: ['draft', 'dispatched', 'cancelled'], dispatched: ['in_transit', 'delayed', 'cancelled'],
  in_transit: ['delayed', 'completed', 'cancelled'], delayed: ['in_transit', 'completed', 'cancelled'],
};
export const VEHICLE_MOVES: Record<string, string[]> = {
  available: ['in_maintenance', 'out_of_service', 'retired'], in_maintenance: ['available', 'out_of_service'],
  out_of_service: ['available', 'in_maintenance', 'retired'],
};
export const ORDER_MOVES: Record<string, string[]> = { open: ['in_progress', 'cancelled'], in_progress: ['completed', 'cancelled'] };
export const INCIDENT_MOVES: Record<string, string[]> = { open: ['investigating', 'resolved'], investigating: ['resolved'] };
const COVERS: Record<string, string[]> = { B: ['van'], C: ['van', 'rigid_truck', 'refrigerated'], CE: ['van', 'rigid_truck', 'refrigerated', 'articulated'] };

export const rule = (message: string, code = 'business_rule_violation', details = {}) => new ApiError(422, code, message, details);
export const conflict = (message: string, code = 'conflict') => new ApiError(409, code, message);
export const invalid = (message: string, details = {}) => new ApiError(400, 'validation_error', message, details);

export function transition(table: Record<string, string[]>, current: string, target: string, entity: string) {
  const allowed = table[current] ?? [];
  if (!allowed.includes(target)) throw rule(`${entity} cannot move from '${current}' to '${target}'.`, 'invalid_transition', { current, requested: target, allowed });
}

export const num = (v: unknown) => Number(v);
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const money = (v: number) => (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2);
export const dec = (v: number, places = 2) => String(Number(v.toFixed(places)));
export const ratio = (n: number, d: number, places = 1, scale = 100) => (d ? ((n * scale) / d).toFixed(places) : null);

export function overdueReasons(schedule: Row, odometer: number, today: string): string[] {
  if (!schedule.is_active) return [];
  const out: string[] = [];
  if (schedule.next_due_date && schedule.next_due_date < today) out.push(`due ${schedule.next_due_date}`);
  if (schedule.next_due_km != null && odometer >= num(schedule.next_due_km)) out.push(`due at ${schedule.next_due_km} km`);
  return out;
}
export const licenseState = (expiry: string, today: string) => (expiry < today ? 'expired' : expiry <= addDays(today, 30) ? 'expiring' : 'valid');

export const loadKg = (db: Db, tripId: number) => sum(db.select('deliveries', (d) => d.trip_id === tripId && d.status !== 'cancelled').map((d) => num(d.weight_kg)));

export function blockers(db: Db, trip: Row, forDispatch: boolean, now: number) {
  const out: { code: string; message: string }[] = [];
  const block = (code: string, message: string) => out.push({ code, message });
  const today = new Date(now).toISOString().slice(0, 10);
  const vehicle = trip.vehicle_id ? db.find('vehicles', trip.vehicle_id) : undefined;
  const driver = trip.driver_id ? db.find('drivers', trip.driver_id) : undefined;
  if (!vehicle) block('vehicle_missing', 'No vehicle assigned.');
  if (!driver) block('driver_missing', 'No driver assigned.');
  if (driver) {
    if (driver.employment_status !== 'active') block('driver_unavailable', `Driver employment status is '${driver.employment_status}'.`);
    const end = String(trip.planned_end).slice(0, 10);
    if (driver.license_expiry < (end > today ? end : today)) block('license_expired', `Driver licence expires ${driver.license_expiry}, before the trip ends.`);
  }
  if (vehicle) {
    if (['retired', 'out_of_service'].includes(vehicle.status) || (forDispatch && vehicle.status !== 'available')) block('vehicle_unavailable', `Vehicle status is '${vehicle.status}'.`);
    const load = loadKg(db, trip.id);
    if (load > num(vehicle.capacity_kg)) block('over_capacity', `Load ${load} kg exceeds capacity ${vehicle.capacity_kg} kg.`);
  }
  if (vehicle && driver && !COVERS[driver.license_class]?.includes(vehicle.vehicle_type)) block('license_class', `Licence class ${driver.license_class} does not cover ${vehicle.vehicle_type}.`);
  for (const other of db.select('trips', (t) => t.id !== trip.id && RESERVING.includes(t.status))) {
    const overlap = Date.parse(trip.planned_start) < Date.parse(other.planned_end) && Date.parse(other.planned_start) < Date.parse(trip.planned_end);
    if (!overlap && !(forDispatch && ACTIVE.includes(other.status))) continue;
    if (vehicle && other.vehicle_id === vehicle.id) block('vehicle_conflict', `Vehicle is committed to trip ${other.reference}.`);
    if (driver && other.driver_id === driver.id) block('driver_conflict', `Driver is committed to trip ${other.reference}.`);
  }
  if (vehicle && forDispatch) {
    for (const s of db.select('maintenance_schedules', (r) => r.vehicle_id === vehicle.id)) {
      const reasons = overdueReasons(s, num(vehicle.odometer_km), today);
      if (reasons.length) block('maintenance_overdue', `'${s.name}' is overdue (${reasons.join(', ')}).`);
    }
    for (const d of db.select('defects', (r) => r.vehicle_id === vehicle.id && ['open', 'in_repair'].includes(r.status) && ['high', 'critical'].includes(r.severity))) block('blocking_defect', `Unresolved ${d.severity} defect #${d.id}.`);
    for (const i of db.select('incidents', (r) => r.vehicle_id === vehicle.id && r.status !== 'resolved' && r.severity === 'critical' && ['accident', 'breakdown'].includes(r.kind))) block('open_incident', `Unresolved critical incident ${i.reference}.`);
  }
  if (forDispatch) {
    if (Date.parse(trip.planned_start) - now > 86400000) block('too_early', 'Dispatch opens 24 hours before the planned start.');
    if (Date.parse(trip.planned_end) <= now) block('window_expired', 'The planned window has passed; replan the trip.');
  }
  return out;
}

export function fuelEfficiency(records: Row[]) {
  const ordered = [...records].sort((a, b) => num(a.odometer_km) - num(b.odometer_km) || Date.parse(a.filled_at) - Date.parse(b.filled_at));
  let distance = 0, litres = 0, cost = 0, pendingLitres = 0, pendingCost = 0;
  let anchor: number | null = null;
  for (const r of ordered) {
    if (anchor !== null) { pendingLitres += num(r.litres); pendingCost += num(r.total_cost); }
    if (r.is_full_tank) {
      if (anchor !== null) { distance += num(r.odometer_km) - anchor; litres += pendingLitres; cost += pendingCost; }
      anchor = num(r.odometer_km); pendingLitres = 0; pendingCost = 0;
    }
  }
  return { measured_distance_km: dec(distance, 1), measured_litres: dec(litres), litres_per_100km: ratio(litres, distance, 2), km_per_litre: ratio(distance, litres, 2, 1), fuel_cost_per_km: ratio(cost, distance, 3, 1) };
}
