/**
 * Contract comparison. "harness" = tests/contract/harness.py, a test-only loopback server over the backend's route
 * table and in-memory store. This exercises the real HTTP adapter, but NOT Django, DRF or a database.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApiClient, memoryStore } from '../src/api/client';
import { httpTransport } from '../src/api/httpTransport';
import { ApiError, type Method, type Transport } from '../src/api/transport';
import { mock, signIn } from './support';

const here = path.dirname(fileURLToPath(import.meta.url));
let server: ChildProcess;
let real: Transport;

before(async () => {
  server = spawn(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [path.join(here, 'contract/harness.py'), '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<string>((resolve, reject) => {
    server.stdout!.on('data', (d) => { const m = /PORT (\d+)/.exec(String(d)); if (m) resolve(m[1]!); });
    server.on('exit', (code) => reject(new Error(`harness exited ${code}`)));
  });
  real = httpTransport(`http://127.0.0.1:${port}/api/v1`);
});
after(() => { server.kill(); });

const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
/** Key names and value types; null matches anything because the two data sets differ. */
function shape(v: unknown, depth = 0): any {
  if (Array.isArray(v)) return v.length && depth < 4 ? [shape(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape((v as any)[k], depth + 1)]));
  return kind(v);
}
function compatible(a: any, b: any, where: string) {
  if (a === 'null' || b === 'null') return;
  if (Array.isArray(a) && Array.isArray(b)) { if (a.length && b.length) compatible(a[0], b[0], `${where}[]`); return; }
  if (typeof a === 'object' && typeof b === 'object') {
    assert.deepEqual(Object.keys(a), Object.keys(b), `keys differ at ${where}`);
    for (const k of Object.keys(a)) compatible(a[k], b[k], `${where}.${k}`);
    return;
  }
  assert.deepEqual(a, b, `type differs at ${where}`);
}
async function outcome(api: ApiClient, method: Method, url: string, body?: unknown, query?: Record<string, string>) {
  try { return { status: 200, code: '', body: await api.request<any>(method, url, { body, query }) }; }
  catch (e) { if (!(e instanceof ApiError)) throw e; return { status: e.status, code: e.code, body: e.details as any }; }
}

const READS = ['auth/me', 'auth/me/driver', 'users', 'users/assignees', 'users/1', 'vehicles', 'vehicles/1', 'vehicles/1/history', 'vehicles/1/fuel-efficiency',
  'drivers', 'drivers/1', 'trips', 'trips/1', 'trips/1/readiness', 'trips/1/assignment-options', 'trips/1/costs', 'deliveries', 'deliveries/1',
  'maintenance/schedules', 'maintenance/work-orders', 'maintenance/work-orders/1', 'defects', 'fuel', 'expenses', 'incidents', 'incidents/1', 'actions/mine', 'alerts',
  'analytics/dashboard', 'analytics/trips', 'analytics/deliveries', 'analytics/drivers', 'analytics/fleet-utilization', 'analytics/availability', 'analytics/fuel', 'analytics/maintenance'];

for (const who of ['admin', 'fleet', 'dispatch', 'maintenance', 'analyst', 'driver1']) {
  test(`reads by ${who}: same status, error code and shape from mock and route table`, async () => {
    const a = await signIn(real, who), b = await signIn(mock(), who);
    for (const url of READS) {
      const x = await outcome(a, 'GET', url), y = await outcome(b, 'GET', url);
      assert.deepEqual([y.status, y.code], [x.status, x.code], `GET ${url}`);
      if (x.status === 200) compatible(shape(y.body), shape(x.body), url);
      if (url === 'auth/me') assert.deepEqual([...y.body.permissions].sort(), [...x.body.permissions].sort(), 'permission list');
    }
  });
}

test('invalid queries and bodies are refused by both', async () => {
  const a = await signIn(real, 'admin'), b = await signIn(mock(), 'admin');
  const cases: [Method, string, unknown?, Record<string, string>?][] = [
    ['GET', 'vehicles', undefined, { colour: 'red' }], ['GET', 'vehicles', undefined, { ordering: 'make' }], ['GET', 'vehicles', undefined, { page_size: '500' }],
    ['GET', 'vehicles/9999'], ['GET', 'no-such-endpoint'], ['POST', 'vehicles', { registration_number: 'X' }], ['POST', 'trips/1/dispatch', {}], ['POST', 'trips/1/schedule', { bogus: 1 }],
  ];
  for (const [method, url, body, query] of cases) {
    const x = await outcome(a, method, url, body, query), y = await outcome(b, method, url, body, query);
    assert.deepEqual([y.status, y.code], [x.status, x.code], `${method} ${url} ${JSON.stringify(query ?? body)}`);
    assert.ok(x.status >= 400);
  }
});

/** A full operating cycle, using the same bodies the screens send. */
async function lifecycle(transport: Transport) {
  const fleet = await signIn(transport, 'fleet'), dispatch = await signIn(transport, 'dispatch'), admin = await signIn(transport, 'admin');
  const log: [string, number, string, any][] = [];
  const run = async (label: string, api: ApiClient, method: Method, url: string, body?: unknown) => {
    const r = await outcome(api, method, url, body);
    log.push([label, r.status, r.code, shape(r.body)]);
    return r.body;
  };
  const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const at = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
  const v = await run('vehicle', fleet, 'POST', 'vehicles', { registration_number: 'ZZ-900', vehicle_type: 'van', make: 'M', model: 'N', year: 2024, capacity_kg: '1000.00', odometer_km: '10.0', acquisition_date: day(-10), acquisition_cost: '100.00' });
  await run('vehicle duplicate', fleet, 'POST', 'vehicles', { registration_number: 'ZZ-900', vehicle_type: 'van', make: 'M', model: 'N', year: 2024, capacity_kg: '1000.00', odometer_km: '10.0', acquisition_date: day(-10), acquisition_cost: '100.00' });
  const d = await run('driver', fleet, 'POST', 'drivers', { employee_code: 'ZZ9', full_name: 'Zed', phone: '1', license_number: 'ZZ-L', license_class: 'CE', license_expiry: day(400) });
  const t = await run('trip', dispatch, 'POST', 'trips', { reference: 'ZZ-T1', origin: 'A', destination: 'B', planned_start: at(200), planned_end: at(204), planned_distance_km: '50.0', vehicle_id: v.id, driver_id: d.id });
  await run('schedule without delivery', dispatch, 'POST', `trips/${t.id}/schedule`, {});
  await run('unschedule', dispatch, 'POST', `trips/${t.id}/unschedule`, {});
  const parcel = await run('delivery', dispatch, 'POST', 'deliveries', { trip_id: t.id, reference: 'ZZ-D1', recipient_name: 'R', recipient_contact: 'c', address: 'x', quantity: 10, weight_kg: '100.00' });
  await run('readiness', dispatch, 'GET', `trips/${t.id}/readiness`);
  await run('overweight', dispatch, 'POST', 'deliveries', { trip_id: t.id, reference: 'ZZ-D2', recipient_name: 'R', recipient_contact: 'c', address: 'x', quantity: 1, weight_kg: '5000.00' });
  await run('schedule', dispatch, 'POST', `trips/${t.id}/schedule`, {});
  await run('fleet cannot start', fleet, 'POST', `trips/${t.id}/start`, {});
  await run('dispatch', dispatch, 'POST', `trips/${t.id}/dispatch`, {});
  await run('outcome too early', dispatch, 'POST', `deliveries/${parcel.id}/outcome`, { outcome: 'failed', reason: 'x' });
  await run('start', dispatch, 'POST', `trips/${t.id}/start`, {});
  await run('delay', dispatch, 'POST', `trips/${t.id}/delay`, { note: 'traffic', revised_eta: at(300) });
  await run('resume', dispatch, 'POST', `trips/${t.id}/resume`, {});
  await run('complete with pending', dispatch, 'POST', `trips/${t.id}/complete`, { end_odometer_km: '70.0' });
  await run('partial without proof', dispatch, 'POST', `deliveries/${parcel.id}/outcome`, { outcome: 'partial', delivered_quantity: 4, reason: 'short' });
  await run('partial', dispatch, 'POST', `deliveries/${parcel.id}/outcome`, { outcome: 'partial', delivered_quantity: 4, reason: 'short', proof: { received_by: 'C', method: 'signature', file_reference: 'pod/1' } });
  await run('fuel', dispatch, 'POST', 'fuel', { vehicle_id: v.id, trip_id: t.id, filled_at: at(0), litres: '20.00', total_cost: '30.00', odometer_km: '40.0', is_full_tank: true, station: 's', receipt_reference: 'ZZ-R1' });
  await run('expense', dispatch, 'POST', 'expenses', { trip_id: t.id, category: 'toll', amount: '5.00', description: 'toll', incurred_at: at(0) });
  await run('complete', dispatch, 'POST', `trips/${t.id}/complete`, { end_odometer_km: '70.0' });
  await run('costs', dispatch, 'GET', `trips/${t.id}/costs`);
  const again = await run('trip 2', dispatch, 'POST', 'trips', { reference: 'ZZ-T2', origin: 'B', destination: 'A', planned_start: at(400), planned_end: at(404), planned_distance_km: '50.0' });
  await run('redeliver', dispatch, 'POST', `deliveries/${parcel.id}/redeliver`, { trip_id: again.id, reference: 'ZZ-D3' });
  const defect = await run('defect', admin, 'POST', 'defects', { vehicle_id: v.id, severity: 'critical', description: 'brakes' });
  const order = await run('work order', admin, 'POST', 'maintenance/work-orders', { vehicle_id: v.id, kind: 'repair', description: 'fix', scheduled_for: day(0), defect_ids: [defect.id] });
  await run('start work', admin, 'POST', `maintenance/work-orders/${order.id}/start`, {});
  await run('complete work', admin, 'POST', `maintenance/work-orders/${order.id}/complete`, { cost: '12.50', service_notes: 'done' });
  const schedule = await run('maintenance schedule', admin, 'POST', 'maintenance/schedules', { vehicle_id: v.id, name: 'Service', interval_days: 90, next_due_date: day(30) });
  await run('schedule edit', admin, 'PATCH', `maintenance/schedules/${schedule.id}`, { is_active: false });
  const incident = await run('incident', admin, 'POST', 'incidents', { kind: 'other', severity: 'low', description: 'scrape', occurred_at: at(-1), vehicle_id: v.id });
  const action = await run('action', admin, 'POST', `incidents/${incident.id}/actions`, { description: 'check', assignee_id: 1, due_date: day(2) });
  await run('resolve with open action', admin, 'POST', `incidents/${incident.id}/status`, { status: 'resolved', resolution: 'ok' });
  await run('finish action', admin, 'POST', `actions/${action.id}/complete`, { note: 'ok' });
  await run('resolve', admin, 'POST', `incidents/${incident.id}/status`, { status: 'resolved', resolution: 'ok' });
  await run('alerts refresh', admin, 'POST', 'alerts/refresh', {});
  await run('retire', fleet, 'POST', `vehicles/${v.id}/status`, { status: 'retired', reason: 'test' });
  await run('self demote', admin, 'PATCH', 'users/1', { role: 'driver' });
  return log;
}

test('a full operating cycle behaves the same in the mock and the route table', async () => {
  const x = await lifecycle(real), y = await lifecycle(mock());
  const differences: string[] = [];
  x.forEach(([label, status, code, form], i) => {
    const other = y[i]!;
    if (status !== other[1] || code !== other[2]) differences.push(`${label}: route table ${status} ${code} / mock ${other[1]} ${other[2]}`);
    else if (status === 200) compatible(other[3], form, label);
  });
  assert.deepEqual(differences, []);
});

test('expired access tokens are refreshed over real HTTP and reuse of a rotated token ends all sessions', async () => {
  const tokens = memoryStore();
  const api = new ApiClient(real, tokens);
  await api.login('analyst@example.test', 'Mock-pass-2026');
  const first = tokens.get()!;
  tokens.set({ access: 'garbage', refresh: first.refresh });
  await api.get('auth/me');
  assert.notEqual(tokens.get()!.refresh, first.refresh);
  const replay = await real.send({ method: 'POST', path: 'auth/refresh', body: { refresh: first.refresh } });
  assert.equal((replay.body as any).error.code, 'token_reused');
  assert.equal((await outcome(api, 'GET', 'auth/me')).status, 401);
  assert.equal(tokens.get(), null);
});
