import { useAuth } from '../auth/AuthContext';
import type { Defect, Driver, Efficiency, Schedule, StatusHistory, Trip, Vehicle, WorkOrder } from '../api/types';
import { FormButton } from '../components/forms';
import { Async, Badge, Card, Facts, PageHead, ResourceList, Table, options, useLoad, useLookup } from '../components/ui';
import { amount, dash, dateTime, label, number } from '../format';
import { go } from '../router';
import type { Field } from '../validation';
import { TripTable } from './trips';

const TYPES = options('van', 'rigid_truck', 'articulated', 'refrigerated');
const STATUSES = options('available', 'on_trip', 'in_maintenance', 'out_of_service', 'retired');
const CLASSES: [string, string][] = [['B', 'B (van)'], ['C', 'C (van, rigid, refrigerated)'], ['CE', 'CE (all types)']];
const EMPLOYMENT = options('active', 'on_leave', 'suspended', 'terminated');
const MANUAL: Record<string, string[]> = { available: ['in_maintenance', 'out_of_service', 'retired'], in_maintenance: ['available', 'out_of_service'], out_of_service: ['available', 'in_maintenance', 'retired'] };

function vehicleFields(v?: Vehicle): Field[] {
  const shared: Field[] = [
    { name: 'registration_number', label: 'Registration', required: true, max: 20, initial: v?.registration_number },
    { name: 'vehicle_type', label: 'Type', type: 'select', options: TYPES, required: true, initial: v?.vehicle_type },
    { name: 'make', label: 'Make', required: true, max: 60, initial: v?.make },
    { name: 'model', label: 'Model', required: true, max: 60, initial: v?.model },
    { name: 'capacity_kg', label: 'Capacity (kg)', type: 'decimal', places: 2, min: 0.01, required: true, initial: v?.capacity_kg },
    { name: 'odometer_km', label: 'Odometer (km)', type: 'decimal', places: 1, required: true, initial: v?.odometer_km, hint: v ? 'Cannot decrease.' : undefined },
  ];
  if (v) return shared;
  return [...shared,
    { name: 'year', label: 'Year', type: 'int', min: 1980, maxValue: 2100, required: true },
    { name: 'acquisition_date', label: 'Acquired on', type: 'date', required: true },
    { name: 'acquisition_cost', label: 'Acquisition cost', type: 'decimal', places: 2, required: true },
  ];
}

export function Vehicles() {
  const { api, can } = useAuth();
  return (
    <>
      <PageHead title="Vehicles">
        {can('vehicles.write') && <FormButton primary text="Add vehicle" submitLabel="Create vehicle" fields={vehicleFields()} onSubmit={async (b) => { const v = await api.post<Vehicle>('vehicles', b); go(`vehicles/${v.id}`); }} />}
      </PageHead>
      <Card>
        <ResourceList<Vehicle> path="vehicles" caption="Vehicles" searchable="Registration, make or model" empty="No vehicles yet."
          filters={[{ name: 'status', label: 'Status', options: STATUSES }, { name: 'vehicle_type', label: 'Type', options: TYPES }]}
          columns={() => [
            { head: 'Registration', sort: 'registration_number', cell: (v) => <a href={`#/vehicles/${v.id}`}>{v.registration_number}</a> },
            { head: 'Type', cell: (v) => label(v.vehicle_type) }, { head: 'Make and model', cell: (v) => `${v.make} ${v.model}` },
            { head: 'Capacity kg', sort: 'capacity_kg', numeric: true, cell: (v) => number(v.capacity_kg) },
            { head: 'Odometer km', sort: 'odometer_km', numeric: true, cell: (v) => number(v.odometer_km, 1) },
            { head: 'Status', cell: (v) => <Badge value={v.status} /> },
          ]} />
      </Card>
    </>
  );
}

export function VehicleDetail({ id }: { id: number }) {
  const { api, can } = useAuth();
  const state = useLoad(async () => {
    const [vehicle, history, efficiency] = await Promise.all([api.get<Vehicle>(`vehicles/${id}`), api.get<StatusHistory[]>(`vehicles/${id}/history`), api.get<Efficiency>(`vehicles/${id}/fuel-efficiency`)]);
    return { vehicle, history, efficiency };
  }, [id]);
  return (
    <Async state={state}>{({ vehicle: v, history, efficiency: e }) => (
      <>
        <PageHead title={v.registration_number} back={['vehicles', 'Vehicles']}>
          {can('vehicles.write') && <FormButton text="Edit" title="Edit vehicle" patch submitLabel="Save changes" fields={vehicleFields(v)} onSubmit={async (b) => { await api.patch(`vehicles/${id}`, b); state.reload(); }} />}
          {can('vehicles.status') && MANUAL[v.status] && <FormButton text="Change status" submitLabel="Change status" fields={[
            { name: 'status', label: 'New status', type: 'select', required: true, options: options(...MANUAL[v.status]!) },
            { name: 'reason', label: 'Reason', required: true, max: 300 },
          ]} onSubmit={async (b) => { await api.post(`vehicles/${id}/status`, b); state.reload(); }} />}
        </PageHead>
        <Card title="Details"><Facts items={[
          ['Status', <Badge value={v.status} />], ['Type', label(v.vehicle_type)], ['Make and model', `${v.make} ${v.model} (${v.year})`],
          ['Capacity', `${number(v.capacity_kg, 2)} kg`], ['Odometer', `${number(v.odometer_km, 1)} km`], ['Acquired', v.acquisition_date], ['Acquisition cost', amount(v.acquisition_cost)],
        ]} /></Card>
        <Card title="Fuel efficiency (full-tank to full-tank)"><Facts items={[
          ['L / 100 km', dash(e.litres_per_100km)], ['km / L', dash(e.km_per_litre)], ['Fuel cost / km', dash(e.fuel_cost_per_km)],
          ['Measured distance', `${number(e.measured_distance_km, 1)} km`], ['Measured litres', number(e.measured_litres, 2)],
        ]} /></Card>
        {can('maintenance.read') && <VehicleMaintenance id={id} />}
        {can('trips.read') && <VehicleTrips id={id} />}
        <Card title="Status history"><Table caption="Status history" rows={[...history].reverse()} empty="No history." columns={[
          { head: 'When', cell: (h) => dateTime(h.changed_at) }, { head: 'Change', cell: (h) => `${label(h.from_status)} → ${label(h.to_status)}` }, { head: 'Reason', cell: (h) => h.reason },
        ]} /></Card>
      </>
    )}</Async>
  );
}

function VehicleMaintenance({ id }: { id: number }) {
  const { api } = useAuth();
  const state = useLoad(async () => {
    const [schedules, orders, defects] = await Promise.all([api.listAll<Schedule>('maintenance/schedules', { vehicle_id: id }), api.listAll<WorkOrder>('maintenance/work-orders', { vehicle_id: id }), api.listAll<Defect>('defects', { vehicle_id: id })]);
    return { schedules, orders, defects };
  }, [id]);
  return (
    <Card title="Maintenance and defects" actions={<a href="#/maintenance">Workshop</a>}>
      <Async state={state}>{(d) => (
        <>
          <Table caption="Schedules" empty="No maintenance schedules." rows={d.schedules} columns={[{ head: 'Schedule', cell: (s) => s.name }, { head: 'Next due', cell: (s) => s.next_due_date ?? `${s.next_due_km} km` }, { head: 'State', cell: (s) => <Badge value={s.is_overdue ? 'overdue' : s.is_active ? 'on time' : 'inactive'} tone={s.is_overdue ? 'bad' : s.is_active ? 'good' : 'muted'} /> }]} />
          <Table caption="Work orders" empty="No work orders." rows={d.orders} columns={[{ head: 'Work order', cell: (w) => w.description }, { head: 'Scheduled', cell: (w) => w.scheduled_for }, { head: 'Cost', numeric: true, cell: (w) => amount(w.cost) }, { head: 'Status', cell: (w) => <Badge value={w.status} /> }]} />
          <Table caption="Defects" empty="No defects reported." rows={d.defects} columns={[{ head: 'Defect', cell: (x) => x.description }, { head: 'Severity', cell: (x) => <Badge value={x.severity} /> }, { head: 'Status', cell: (x) => <Badge value={x.status} /> }]} />
        </>
      )}</Async>
    </Card>
  );
}

function VehicleTrips({ id }: { id: number }) {
  const { api } = useAuth();
  const state = useLoad(() => api.list<Trip>('trips', { vehicle_id: id, ordering: '-planned_start', page_size: 10 }), [id]);
  return <Card title="Recent trips"><Async state={state}>{(d) => <TripTable rows={d.results} empty="No trips for this vehicle." />}</Async></Card>;
}

function driverFields(users: [string, string][], d?: Driver): Field[] {
  return [
    { name: 'full_name', label: 'Full name', required: true, max: 120, initial: d?.full_name },
    { name: 'employee_code', label: 'Employee code', required: true, max: 20, initial: d?.employee_code },
    { name: 'phone', label: 'Phone', required: true, max: 30, initial: d?.phone },
    { name: 'license_number', label: 'Licence number', required: true, max: 40, initial: d?.license_number },
    { name: 'license_class', label: 'Licence class', type: 'select', options: CLASSES, required: true, initial: d?.license_class },
    { name: 'license_expiry', label: 'Licence expiry', type: 'date', required: true, initial: d?.license_expiry },
    { name: 'employment_status', label: 'Employment', type: 'select', options: EMPLOYMENT, initial: d?.employment_status ?? 'active' },
    users.length
      ? { name: 'user_id', label: 'Linked driver account', type: 'select', options: users, numeric: true, nullable: true, initial: d?.user_id ? String(d.user_id) : '' }
      : { name: 'user_id', label: 'Linked driver account id', type: 'int', min: 1, nullable: true, initial: d?.user_id ? String(d.user_id) : '' },
  ];
}
function useDriverAccounts(): [string, string][] {
  return useLookup('users/assignees', 'users.lookup', 'User').rows.filter((u: any) => u.role === 'driver').map((u: any) => [String(u.id), u.full_name]);
}

export function Drivers() {
  const { api, can } = useAuth();
  const users = useDriverAccounts();
  return (
    <>
      <PageHead title="Drivers">
        {can('drivers.write') && <FormButton primary text="Add driver" submitLabel="Create driver" fields={driverFields(users)} onSubmit={async (b) => { const d = await api.post<Driver>('drivers', b); go(`drivers/${d.id}`); }} />}
      </PageHead>
      <Card>
        <ResourceList<Driver> path="drivers" caption="Drivers" searchable="Name, employee code or licence" empty="No drivers yet."
          filters={[{ name: 'employment_status', label: 'Employment', options: EMPLOYMENT }, { name: 'license_class', label: 'Class', options: CLASSES }, { name: 'license_expires_before', label: 'Licence expires before', type: 'date' }]}
          columns={() => [
            { head: 'Name', sort: 'full_name', cell: (d) => <a href={`#/drivers/${d.id}`}>{d.full_name}</a> }, { head: 'Code', cell: (d) => d.employee_code }, { head: 'Class', cell: (d) => d.license_class },
            { head: 'Licence expiry', sort: 'license_expiry', cell: (d) => <>{d.license_expiry} {d.license_state !== 'valid' && <Badge value={d.license_state} />}</> },
            { head: 'Employment', cell: (d) => label(d.employment_status) }, { head: 'Availability', cell: (d) => <Badge value={d.availability} /> },
          ]} />
      </Card>
    </>
  );
}

export function DriverDetail({ id }: { id: number }) {
  const { api, can } = useAuth();
  const users = useDriverAccounts();
  const state = useLoad(() => api.get<Driver>(`drivers/${id}`), [id]);
  const trips = useLoad(() => (can('trips.read') ? api.list<Trip>('trips', { driver_id: id, ordering: '-planned_start', page_size: 10 }) : Promise.resolve(null)), [id]);
  return (
    <Async state={state}>{(d) => (
      <>
        <PageHead title={d.full_name} back={['drivers', 'Drivers']}>
          {can('drivers.write') && <FormButton text="Edit" title="Edit driver" patch submitLabel="Save changes" fields={driverFields(users, d)} onSubmit={async (b) => { await api.patch(`drivers/${id}`, b); state.reload(); }} />}
        </PageHead>
        <Card title="Profile"><Facts items={[
          ['Availability', <Badge value={d.availability} />], ['Employment', label(d.employment_status)], ['Employee code', d.employee_code], ['Phone', d.phone],
          ['Licence', `${d.license_number} (class ${d.license_class})`], ['Expiry', <>{d.license_expiry} <Badge value={d.license_state} /></>],
          ['Active trip', d.active_trip_id ? <a href={`#/trips/${d.active_trip_id}`}>Open trip</a> : '—'],
        ]} /></Card>
        {trips.data && <Card title="Recent trips"><TripTable rows={trips.data.results} empty="No trips for this driver." /></Card>}
      </>
    )}</Async>
  );
}
