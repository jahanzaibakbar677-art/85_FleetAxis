/** Mock reports over the synthetic data, following fleet/core/services/analytics.py. */
import { addDays, type Db, type Row } from './db';
import { ACTIVE, dec, fuelEfficiency, invalid, money, num, overdueReasons, ratio, sum } from './rules';

function period(now: number, q: Record<string, string>) {
  const to = q.date_to ?? new Date(now).toISOString().slice(0, 10);
  const from = q.date_from ?? addDays(to, -29);
  const start = Date.parse(from), dayEnd = Date.parse(addDays(to, 1));
  if (Number.isNaN(start) || Number.isNaN(dayEnd) || from > to || (Date.parse(to) - start) / 86400000 > 366) throw invalid('Use a period of 1 to 367 days.', { date_from: ['Invalid range.'] });
  const end = Math.max(start, Math.min(dayEnd, now));
  return { label: { date_from: from, date_to: to }, start, end, dayEnd, hours: (end - start) / 3600000 };
}
const within = (v: string | null, a: number, b: number) => !!v && Date.parse(v) >= a && Date.parse(v) < b;

function mergedHours(intervals: [number, number][], start: number, end: number) {
  const clipped = intervals.filter(([a, b]) => a < end && b > start).map(([a, b]) => [Math.max(a, start), Math.min(b, end)] as [number, number]).sort((x, y) => x[0] - y[0]);
  let total = 0, current: [number, number] | null = null;
  for (const [a, b] of clipped) {
    if (current && a <= current[1]) current = [current[0], Math.max(current[1], b)];
    else { if (current) total += current[1] - current[0]; current = [a, b]; }
  }
  if (current) total += current[1] - current[0];
  return Number((total / 3600000).toFixed(1));
}
const counts = (rows: Row[]) => rows.reduce<Record<string, number>>((o, r) => ({ ...o, [r.status]: (o[r.status] ?? 0) + 1 }), {});
const fleet = (db: Db) => db.select('vehicles', (v) => v.status !== 'retired');

export function dashboard(db: Db) {
  const count = (t: string, s: string[]) => db.select(t, (r) => s.includes(r.status)).length;
  return {
    vehicles_total: fleet(db).length, vehicle_status_counts: counts(fleet(db)), active_trips: count('trips', ACTIVE), scheduled_trips: count('trips', ['scheduled']),
    delayed_trips: count('trips', ['delayed']), pending_deliveries: count('deliveries', ['pending']), open_incidents: count('incidents', ['open', 'investigating']),
    open_work_orders: count('work_orders', ['open', 'in_progress']), open_alerts: count('alerts', ['active', 'acknowledged']),
  };
}

export function report(db: Db, name: string, now: number, q: Record<string, string>) {
  const p = period(now, q);
  const cohort = () => db.select('trips', (t) => within(t.planned_start, p.start, p.dayEnd));
  if (name === 'fleet-utilization') {
    let total = 0;
    const vehicles = fleet(db).map((v) => {
      const used = mergedHours(db.select('trips', (t) => t.vehicle_id === v.id && t.actual_start).map((t) => [Date.parse(t.actual_start), t.actual_end ? Date.parse(t.actual_end) : now]), p.start, p.end);
      total += used;
      return { vehicle_id: v.id, registration_number: v.registration_number, trip_hours: used.toFixed(1), utilization_pct: ratio(used, p.hours) };
    }).sort((a, b) => num(b.trip_hours) - num(a.trip_hours));
    return { ...p.label, fleet_utilization_pct: ratio(total, p.hours * vehicles.length), vehicles };
  }
  if (name === 'availability') {
    let total = 0;
    const vehicles = fleet(db).map((v) => {
      const down = mergedHours(db.select('work_orders', (w) => w.vehicle_id === v.id && w.started_at && w.status !== 'cancelled').map((w) => [Date.parse(w.started_at), w.completed_at ? Date.parse(w.completed_at) : now]), p.start, p.end);
      total += down;
      const pct = ratio(down, p.hours);
      return { vehicle_id: v.id, registration_number: v.registration_number, status: v.status, downtime_hours: down.toFixed(1), availability_pct: pct === null ? null : (100 - num(pct)).toFixed(1) };
    });
    const pct = ratio(total, p.hours * vehicles.length);
    return { ...p.label, status_counts: counts(fleet(db)), downtime_hours: total.toFixed(1), fleet_availability_pct: pct === null ? null : (100 - num(pct)).toFixed(1), vehicles };
  }
  if (name === 'trips') {
    const trips = cohort(), c = counts(trips), done = trips.filter((t) => t.status === 'completed'), late = done.filter((t) => t.was_delayed).length;
    return { ...p.label, total_trips: trips.length, status_counts: c, completion_rate_pct: ratio(done.length, done.length + (c.cancelled ?? 0)), delay_rate_pct: ratio(late, done.length), on_time_rate_pct: ratio(done.length - late, done.length) };
  }
  if (name === 'deliveries') {
    const ids = new Set(cohort().map((t) => t.id)), rows = db.select('deliveries', (d) => ids.has(d.trip_id));
    const c = Object.fromEntries(['pending', 'delivered', 'partial', 'failed', 'cancelled'].map((s) => [s, rows.filter((r) => r.status === s).length])) as Record<string, number>;
    const closed = rows.filter((r) => ['delivered', 'partial', 'failed'].includes(r.status));
    return { ...p.label, total_deliveries: rows.length, status_counts: c, success_rate_pct: ratio(c.delivered!, closed.length), on_time_in_full_pct: ratio(closed.filter((r) => r.status === 'delivered' && !r.is_delayed).length, closed.length), unit_fill_rate_pct: ratio(sum(closed.map((r) => r.delivered_quantity)), sum(closed.map((r) => r.quantity))), delayed_count: rows.filter((r) => r.is_delayed).length };
  }
  if (name === 'fuel') {
    let litres = 0, cost = 0;
    const vehicles = db.select('vehicles').flatMap((v) => {
      const records = db.select('fuel_records', (r) => r.vehicle_id === v.id && within(r.filled_at, p.start, p.end));
      if (!records.length) return [];
      const used = sum(records.map((r) => num(r.litres))), spent = sum(records.map((r) => num(r.total_cost)));
      litres += used; cost += spent;
      return [{ vehicle_id: v.id, registration_number: v.registration_number, litres: dec(used), cost: money(spent), ...fuelEfficiency(records) }];
    });
    return { ...p.label, total_litres: dec(litres), total_cost: money(cost), average_price_per_litre: ratio(cost, litres, 3, 1), vehicles };
  }
  if (name === 'maintenance') {
    const done = db.select('work_orders', (w) => w.status === 'completed' && Date.parse(w.completed_at) >= p.start && Date.parse(w.completed_at) <= p.end);
    const by = (key: string) => done.reduce<Record<string, number>>((o, w) => ({ ...o, [w[key]]: (o[w[key]] ?? 0) + num(w.cost) }), {});
    const today = new Date(now).toISOString().slice(0, 10);
    return {
      ...p.label, completed_work_orders: done.length, total_cost: money(sum(done.map((w) => num(w.cost)))),
      cost_by_kind: Object.fromEntries(Object.entries(by('kind')).map(([k, v]) => [k, money(v)])),
      cost_by_vehicle: Object.entries(by('vehicle_id')).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ vehicle_id: Number(k), cost: money(v) })),
      overdue_schedules: db.select('maintenance_schedules', (s) => overdueReasons(s, num(db.find('vehicles', s.vehicle_id)!.odometer_km), today).length > 0).length,
    };
  }
  const drivers = db.select('drivers').map((d) => {
    const trips = cohort().filter((t) => t.driver_id === d.id), done = trips.filter((t) => t.status === 'completed');
    return { driver_id: d.id, full_name: d.full_name, trips: trips.length, completed: done.length, on_time_rate_pct: ratio(done.filter((t) => !t.was_delayed).length, done.length), distance_km: dec(sum(done.map((t) => num(t.end_odometer_km) - num(t.start_odometer_km))), 1), incidents: db.select('incidents', (i) => i.driver_id === d.id && within(i.occurred_at, p.start, p.dayEnd)).length };
  }).sort((a, b) => b.completed - a.completed || num(b.distance_km) - num(a.distance_km));
  return { ...p.label, drivers };
}
