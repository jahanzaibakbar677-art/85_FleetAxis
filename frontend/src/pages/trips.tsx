import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { AssignmentOptions, Delivery, DeliveryDetail as Detail, Expense, Readiness, Trip, TripCosts, TripDetail as TripFull } from '../api/types';
import { ActionButton, Dialog, Form, FormButton } from '../components/forms';
import { Async, Badge, Card, Facts, PageHead, ResourceList, Table, options, useLoad, useLookup, type Named } from '../components/ui';
import { amount, dash, dateTime, label, localInput, number } from '../format';
import { go } from '../router';
import type { Field } from '../validation';
import { expenseFields } from './costs';

const TRIP_STATUSES = options('draft', 'scheduled', 'dispatched', 'in_transit', 'delayed', 'completed', 'cancelled');
const DELIVERY_STATUSES = options('pending', 'delivered', 'partial', 'failed', 'cancelled');

export function TripTable({ rows, empty }: { rows: Trip[]; empty: string }) {
  return <Table caption="Trips" rows={rows} empty={empty} columns={tripColumns()} />;
}
function tripColumns(vehicles?: Named, drivers?: Named) {
  return [
    { head: 'Trip', sort: 'reference', cell: (t: Trip) => <a href={`#/trips/${t.id}`}>{t.reference}</a> },
    { head: 'Route', cell: (t: Trip) => `${t.origin} → ${t.destination}` },
    { head: 'Planned start', sort: 'planned_start', cell: (t: Trip) => dateTime(t.planned_start) },
    ...(vehicles ? [{ head: 'Vehicle', cell: (t: Trip) => vehicles.name(t.vehicle_id) }] : []),
    ...(drivers ? [{ head: 'Driver', cell: (t: Trip) => drivers.name(t.driver_id) }] : []),
    { head: 'Status', sort: 'status', cell: (t: Trip) => <Badge value={t.status} /> },
  ];
}

function tripFields(vehicles: Named, drivers: Named, t?: Trip): Field[] {
  const soon = new Date(Date.now() + 3 * 3600000); soon.setMinutes(0, 0, 0);
  const local = (v?: string) => (v ? localInput(new Date(v)) : undefined);
  return [
    ...(t ? [] : [{ name: 'reference', label: 'Reference', required: true, max: 30 } as Field]),
    { name: 'origin', label: 'Origin', required: true, max: 120, initial: t?.origin },
    { name: 'destination', label: 'Destination', required: true, max: 120, initial: t?.destination },
    { name: 'planned_start', label: 'Planned start', type: 'datetime', required: true, initial: local(t?.planned_start) ?? localInput(soon) },
    { name: 'planned_end', label: 'Planned end', type: 'datetime', required: true, initial: local(t?.planned_end) ?? localInput(new Date(soon.getTime() + 6 * 3600000)) },
    { name: 'planned_distance_km', label: 'Distance (km)', type: 'decimal', places: 1, min: 0.1, required: true, initial: t?.planned_distance_km },
    { name: 'vehicle_id', label: 'Vehicle', type: 'select', numeric: true, nullable: true, initial: t?.vehicle_id ? String(t.vehicle_id) : '', options: vehicles.rows.filter((v: any) => v.status !== 'retired').map((v: any) => [String(v.id), `${v.registration_number} · ${label(v.vehicle_type)}`]) },
    { name: 'driver_id', label: 'Driver', type: 'select', numeric: true, nullable: true, initial: t?.driver_id ? String(t.driver_id) : '', options: drivers.rows.filter((d: any) => d.employment_status === 'active').map((d: any) => [String(d.id), `${d.full_name} · class ${d.license_class}`]) },
  ];
}
const endAfterStart = (v: Record<string, unknown>): Record<string, string> => (v.planned_start && v.planned_end && Date.parse(String(v.planned_end)) <= Date.parse(String(v.planned_start)) ? { planned_end: 'Must be after the planned start.' } : {});

export function Trips() {
  const { api, can, me } = useAuth();
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const drivers = useLookup('drivers', 'drivers.read', 'Driver');
  return (
    <>
      <PageHead title={me?.role === 'driver' ? 'My trips' : 'Trips and dispatch'}>
        {can('trips.plan') && <FormButton primary text="Plan trip" submitLabel="Create draft trip" fields={tripFields(vehicles, drivers)} check={endAfterStart} onSubmit={async (b) => { const t = await api.post<Trip>('trips', b); go(`trips/${t.id}`); }} />}
      </PageHead>
      <Card>
        <ResourceList<Trip> path="trips" caption="Trips" searchable="Reference, origin or destination" empty="No trips yet."
          filters={[{ name: 'status', label: 'Status', options: TRIP_STATUSES }, { name: 'start_from', label: 'Starts from', type: 'date' }, { name: 'start_to', label: 'Starts to', type: 'date' }]}
          columns={() => tripColumns(me?.role === 'driver' ? undefined : vehicles, me?.role === 'driver' ? undefined : drivers)} />
      </Card>
    </>
  );
}

export function TripDetail({ id }: { id: number }) {
  const { api, can } = useAuth();
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const drivers = useLookup('drivers', 'drivers.read', 'Driver');
  const state = useLoad(async () => {
    const [trip, readiness] = await Promise.all([api.get<TripFull>(`trips/${id}`), api.get<Readiness>(`trips/${id}/readiness`)]);
    return { trip, readiness };
  }, [id]);
  const act = (action: string, body: unknown = {}) => api.post(`trips/${id}/${action}`, body).then(() => state.reload());
  return (
    <Async state={state}>{({ trip: t, readiness }) => {
      const editable = ['draft', 'scheduled'].includes(t.status);
      const progress = can('trips.progress'), plan = can('trips.plan');
      const note: Field = { name: 'note', label: 'Note', type: 'textarea', max: 500 };
      return (
        <>
          <PageHead title={t.reference} back={['trips', 'Trips']}>
            {plan && editable && <FormButton text="Edit plan" patch submitLabel="Save changes" fields={tripFields(vehicles, drivers, t)} onSubmit={async (b) => { await api.patch(`trips/${id}`, b); state.reload(); }} />}
            {plan && t.status === 'draft' && <ActionButton primary text="Schedule" run={() => act('schedule')} />}
            {plan && t.status === 'scheduled' && <><ActionButton primary text="Dispatch" confirm={`Dispatch ${t.reference}? The vehicle will be marked on trip.`} run={() => act('dispatch')} /><ActionButton text="Back to draft" run={() => act('unschedule')} /></>}
            {progress && t.status === 'dispatched' && <ActionButton primary text="Start trip" run={() => act('start')} />}
            {progress && t.status === 'delayed' && <ActionButton primary text="Resume" run={() => act('resume')} />}
            {progress && ['dispatched', 'in_transit'].includes(t.status) && <FormButton text="Report delay" submitLabel="Mark delayed" fields={[{ ...note, required: true }, { name: 'revised_eta', label: 'Revised ETA', type: 'datetime', required: true, initial: localInput(new Date(Date.now() + 4 * 3600000)) }]} onSubmit={(b) => act('delay', b)} />}
            {progress && (t.status === 'in_transit' || (t.status === 'delayed' && t.actual_start)) && <FormButton text="Complete trip" submitLabel="Complete" fields={[{ name: 'end_odometer_km', label: 'End odometer (km)', type: 'decimal', places: 1, required: true, hint: `Start reading ${t.start_odometer_km}` }, note]} onSubmit={(b) => act('complete', b)} />}
            {plan && !['completed', 'cancelled'].includes(t.status) && <FormButton text="Cancel trip" submitLabel="Cancel this trip" fields={[{ name: 'reason', label: 'Reason', required: true, max: 300 }]} onSubmit={(b) => act('cancel', b)} />}
          </PageHead>
          <Card title="Trip"><Facts items={[
            ['Status', <Badge value={t.status} />], ['Route', `${t.origin} → ${t.destination}`], ['Planned', `${dateTime(t.planned_start)} – ${dateTime(t.planned_end)}`],
            ['Actual', `${dateTime(t.actual_start)} – ${dateTime(t.actual_end)}`], ['Revised ETA', dateTime(t.revised_eta)], ['Distance planned', `${number(t.planned_distance_km, 1)} km`],
            ['Vehicle', t.vehicle_id ? (can('vehicles.read') ? <a href={`#/vehicles/${t.vehicle_id}`}>{vehicles.name(t.vehicle_id)}</a> : `Vehicle #${t.vehicle_id}`) : '—'],
            ['Driver', t.driver_id ? (can('drivers.read') ? <a href={`#/drivers/${t.driver_id}`}>{drivers.name(t.driver_id)}</a> : `Driver #${t.driver_id}`) : '—'],
            ['Load', `${number(t.load_kg, 2)} kg`], ['Odometer', `${dash(t.start_odometer_km)} → ${dash(t.end_odometer_km)}`], ...(t.cancellation_reason ? [['Cancelled because', t.cancellation_reason] as [string, string]] : []),
          ]} /></Card>
          {readiness.applicable && (
            <Card title="Dispatch readiness" actions={plan && <Assignment tripId={id} reload={state.reload} />}>
              {readiness.ready ? <p className="notice success">Ready to dispatch{t.status === 'draft' ? ' once scheduled' : ''}.</p>
                : <div className="notice warn"><strong>Not ready to dispatch:</strong><ul>{readiness.blockers.map((b, i) => <li key={i}>{b.message}</li>)}</ul></div>}
            </Card>
          )}
          <Card title="Deliveries" actions={can('deliveries.manage') && editable && <FormButton text="Add delivery" submitLabel="Add delivery" fields={[
            { name: 'reference', label: 'Reference', required: true, max: 30 }, { name: 'recipient_name', label: 'Recipient', required: true, max: 120 }, { name: 'recipient_contact', label: 'Contact', required: true, max: 60 },
            { name: 'address', label: 'Address', required: true, max: 200 }, { name: 'quantity', label: 'Quantity', type: 'int', min: 1, maxValue: 1000000, required: true }, { name: 'weight_kg', label: 'Weight (kg)', type: 'decimal', places: 2, min: 0.01, required: true },
          ]} onSubmit={async (b) => { await api.post('deliveries', { ...b, trip_id: id }); state.reload(); }} />}>
            <Table caption="Trip deliveries" rows={t.deliveries} empty="No deliveries on this trip." columns={deliveryColumns()} />
          </Card>
          {can('expenses.read') && <Costs trip={t} />}
          <Card title="History"><Table caption="Trip history" rows={[...t.history].reverse()} columns={[
            { head: 'When', cell: (h) => dateTime(h.created_at) }, { head: 'Change', cell: (h) => `${label(h.from_status)} → ${label(h.to_status)}` }, { head: 'Note', cell: (h) => h.note || '—' },
          ]} /></Card>
        </>
      );
    }}</Async>
  );
}

function Assignment({ tripId, reload }: { tripId: number; reload: () => void }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" onClick={() => setOpen(true)}>Assign vehicle and driver</button>{open && <Dialog title="Assignment options" close={() => setOpen(false)}><AssignmentForm tripId={tripId} done={() => { setOpen(false); reload(); }} close={() => setOpen(false)} /></Dialog>}</>;
}
function AssignmentForm({ tripId, done, close }: { tripId: number; done: () => void; close: () => void }) {
  const { api } = useAuth();
  const state = useLoad(() => api.get<AssignmentOptions>(`trips/${tripId}/assignment-options`), [tripId]);
  return (
    <Async state={state}>{(o) => {
      const choices = <T extends { id: number; eligible: boolean }>(rows: T[], name: (r: T) => string): [string, string][] => [...rows].sort((a, b) => Number(b.eligible) - Number(a.eligible)).map((r) => [String(r.id), `${name(r)}${r.eligible ? '' : ' (blocked)'}`]);
      const blocked = [...o.vehicles.map((v) => [v.registration_number, v.blockers] as const), ...o.drivers.map((d) => [d.full_name, d.blockers] as const)].filter(([, b]) => b.length);
      return (
        <Form submitLabel="Assign" onCancel={close} fields={[
          { name: 'vehicle_id', label: 'Vehicle', type: 'select', required: true, numeric: true, options: choices(o.vehicles, (v) => v.registration_number) },
          { name: 'driver_id', label: 'Driver', type: 'select', required: true, numeric: true, options: choices(o.drivers, (d) => d.full_name) },
        ]} onSubmit={async (b) => { await api.patch(`trips/${tripId}`, b); done(); }}>
          {blocked.length > 0 && <details><summary>Why some choices are blocked ({blocked.length})</summary><ul>{blocked.map(([n, b]) => <li key={n}><b>{n}:</b> {b.map((x) => x.message).join(' ')}</li>)}</ul></details>}
        </Form>
      );
    }}</Async>
  );
}

function Costs({ trip }: { trip: Trip }) {
  const { api, can } = useAuth();
  const state = useLoad(async () => {
    const [costs, expenses] = await Promise.all([api.get<TripCosts>(`trips/${trip.id}/costs`), api.listAll<Expense>('expenses', { trip_id: trip.id })]);
    return { costs, expenses };
  }, [trip.id, trip.status]);
  const allowed = !(['draft', 'cancelled'].includes(trip.status) && !trip.actual_start);
  return (
    <Card title="Costs" actions={can('expenses.write') && allowed && <FormButton text="Add expense" submitLabel="Add expense" fields={expenseFields()} onSubmit={async (b) => { await api.post('expenses', { ...b, trip_id: trip.id }); state.reload(); }} />}>
      <Async state={state}>{({ costs: c, expenses }) => (
        <>
          <Facts items={[['Linked fuel', amount(c.fuel_cost)], ['Expenses', amount(c.expense_cost)], ['Total', amount(c.total_cost)], ['Cost per km', dash(c.cost_per_km)]]} />
          <Table caption="Trip expenses" rows={expenses} empty="No expenses recorded." columns={[{ head: 'When', cell: (e) => dateTime(e.incurred_at) }, { head: 'Category', cell: (e) => label(e.category) }, { head: 'Description', cell: (e) => e.description }, { head: 'Amount', numeric: true, cell: (e) => amount(e.amount) }]} />
        </>
      )}</Async>
    </Card>
  );
}

function deliveryColumns(trips?: Named) {
  return [
    { head: 'Delivery', sort: 'reference', cell: (d: Delivery) => <a href={`#/deliveries/${d.id}`}>{d.reference}</a> },
    ...(trips ? [{ head: 'Trip', cell: (d: Delivery) => <a href={`#/trips/${d.trip_id}`}>{trips.name(d.trip_id)}</a> }] : []),
    { head: 'Recipient', cell: (d: Delivery) => d.recipient_name }, { head: 'Address', cell: (d: Delivery) => d.address },
    { head: 'Qty', numeric: true, cell: (d: Delivery) => `${d.delivered_quantity} / ${d.quantity}` },
    { head: 'Delivered', sort: 'delivered_at', cell: (d: Delivery) => dateTime(d.delivered_at) },
    { head: 'Status', cell: (d: Delivery) => <><Badge value={d.status} />{d.is_delayed && <Badge value="delayed" />}</> },
  ];
}

export function Deliveries() {
  const trips = useLookup('trips', 'trips.read', 'Trip');
  return (
    <>
      <PageHead title="Delivery tracking" />
      <Card>
        <ResourceList<Delivery> path="deliveries" caption="Deliveries" searchable="Reference, recipient or address" empty="No deliveries yet. Add them from a draft or scheduled trip."
          filters={[{ name: 'status', label: 'Status', options: DELIVERY_STATUSES }, { name: 'is_delayed', label: 'Delayed', options: [['true', 'Yes'], ['false', 'No']] }]}
          columns={() => deliveryColumns(trips)} />
      </Card>
    </>
  );
}

export function DeliveryDetail({ id }: { id: number }) {
  const { api, can } = useAuth();
  const state = useLoad(async () => {
    const delivery = await api.get<Detail>(`deliveries/${id}`);
    return { delivery, trip: await api.get<TripFull>(`trips/${delivery.trip_id}`) };
  }, [id]);
  const targets = useLoad(async () => (can('deliveries.manage') ? (await Promise.all(['draft', 'scheduled'].map((status) => api.listAll<Trip>('trips', { status })))).flat() : []), [id]);
  return (
    <Async state={state}>{({ delivery: d, trip }) => {
      const departed = ['in_transit', 'delayed'].includes(trip.status) && !!trip.actual_start;
      const pending = d.status === 'pending';
      return (
        <>
          <PageHead title={d.reference} back={['deliveries', 'Deliveries']}>
            {can('deliveries.record') && pending && departed && <Outcome delivery={d} reload={state.reload} />}
            {can('deliveries.record') && pending && <FormButton text="Flag delayed" submitLabel="Flag as delayed" fields={[{ name: 'reason', label: 'Reason', required: true, max: 300 }]} onSubmit={async (b) => { await api.post(`deliveries/${id}/delay`, b); state.reload(); }} />}
            {can('deliveries.manage') && pending && ['draft', 'scheduled'].includes(trip.status) && <ActionButton danger text="Cancel delivery" confirm={`Cancel ${d.reference}?`} run={async () => { await api.post(`deliveries/${id}/cancel`); state.reload(); }} />}
            {can('deliveries.manage') && ['failed', 'partial', 'cancelled'].includes(d.status) && <FormButton text="Re-deliver balance" submitLabel="Create re-delivery" fields={[
              { name: 'trip_id', label: 'On trip', type: 'select', required: true, numeric: true, options: (targets.data ?? []).map((t) => [String(t.id), `${t.reference} → ${t.destination}`]), hint: 'Draft or scheduled trips.' },
              { name: 'reference', label: 'New reference', required: true, max: 30 },
            ]} onSubmit={async (b) => { const made = await api.post<Delivery>(`deliveries/${id}/redeliver`, b); go(`deliveries/${made.id}`); }} />}
          </PageHead>
          {pending && !departed && can('deliveries.record') && <p className="notice">An outcome can be recorded after trip {trip.reference} has departed.</p>}
          <Card title="Delivery"><Facts items={[
            ['Status', <><Badge value={d.status} />{d.is_delayed && <Badge value="delayed" />}</>], ['Trip', <a href={`#/trips/${trip.id}`}>{trip.reference}</a>], ['Recipient', d.recipient_name], ['Contact', d.recipient_contact],
            ['Address', d.address], ['Quantity', `${d.delivered_quantity} of ${d.quantity}`], ['Weight', `${number(d.weight_kg, 2)} kg`], ['Delivered at', dateTime(d.delivered_at)], ['Reason', dash(d.outcome_reason)],
          ]} /></Card>
          <Card title="Proof of delivery">
            {d.proof ? <Facts items={[['Received by', d.proof.received_by], ['Method', label(d.proof.method)], ['File reference', <code>{d.proof.file_reference}</code>], ['Recorded', dateTime(d.proof.recorded_at)], ['Note', d.proof.note || '—']]} />
              : <p className="empty">No proof recorded.</p>}
            <p className="hint">The backend stores a text reference only; there is no file upload.</p>
          </Card>
          <Card title="History"><Table caption="Delivery history" rows={[...d.history].reverse()} columns={[{ head: 'When', cell: (h) => dateTime(h.created_at) }, { head: 'Status', cell: (h) => label(h.to_status) }, { head: 'Note', cell: (h) => h.note }]} /></Card>
        </>
      );
    }}</Async>
  );
}

function Outcome({ delivery, reload }: { delivery: Delivery; reload: () => void }) {
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('delivered');
  const fields: Field[] = [
    ...(kind === 'partial' ? [{ name: 'delivered_quantity', label: 'Delivered quantity', type: 'int', required: true, min: 1, maxValue: delivery.quantity - 1 } as Field] : []),
    ...(kind !== 'delivered' ? [{ name: 'reason', label: 'Reason', required: true, max: 300 } as Field] : []),
    ...(kind !== 'failed' ? [
      { name: 'received_by', label: 'Received by', required: true, max: 120 }, { name: 'method', label: 'Proof method', type: 'select', required: true, options: options('signature', 'photo', 'pin_code'), initial: 'signature' },
      { name: 'file_reference', label: 'File reference', required: true, max: 200, hint: 'Text reference; files cannot be uploaded.' }, { name: 'note', label: 'Proof note', max: 300 },
    ] as Field[] : []),
  ];
  return (
    <>
      <button type="button" className="primary" onClick={() => setOpen(true)}>Record outcome</button>
      {open && (
        <Dialog title={`Outcome for ${delivery.reference}`} close={() => setOpen(false)}>
          <label className="block">Outcome<select name="outcome" value={kind} onChange={(e: any) => setKind(e.target.value)}><option value="delivered">Delivered in full</option><option value="partial">Partial</option><option value="failed">Failed</option></select></label>
          <Form key={kind} fields={fields} submitLabel="Save outcome" onCancel={() => setOpen(false)} onSubmit={async (b) => {
            const { received_by, method, file_reference, note, ...rest } = b;
            const proof = kind === 'failed' ? undefined : { received_by, method, file_reference, ...(note ? { note } : {}) };
            await api.post(`deliveries/${delivery.id}/outcome`, { outcome: kind, ...rest, ...(proof ? { proof } : {}) });
            setOpen(false); reload();
          }} />
        </Dialog>
      )}
    </>
  );
}
