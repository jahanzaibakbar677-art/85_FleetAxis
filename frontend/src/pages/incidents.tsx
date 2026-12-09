import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { Incident, IncidentAction, IncidentDetail as Detail, Trip } from '../api/types';
import { FormButton } from '../components/forms';
import { Async, Badge, Card, Facts, PageHead, ResourceList, Table, options, useLoad, useLookup } from '../components/ui';
import { dash, dateTime, label, localInput } from '../format';
import { go } from '../router';

const KINDS = options('accident', 'breakdown', 'delay', 'other');
const SEVERITY = options('low', 'medium', 'high', 'critical');
const STATUSES = options('open', 'investigating', 'resolved');

export function Incidents() {
  const { api, can, me } = useAuth();
  const driver = me?.role === 'driver';
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const drivers = useLookup('drivers', 'drivers.read', 'Driver');
  const trips = useLoad(() => (can('trips.read') ? api.listAll<Trip>('trips', { ordering: '-planned_start' }) : Promise.resolve([] as Trip[])), []);
  return (
    <>
      <PageHead title="Incidents">
        {can('incidents.report') && <FormButton primary text="Report incident" submitLabel="Report incident" fields={[
          { name: 'kind', label: 'Kind', type: 'select', required: true, options: KINDS }, { name: 'severity', label: 'Severity', type: 'select', required: true, options: SEVERITY },
          { name: 'occurred_at', label: 'Occurred at', type: 'datetime', required: true, initial: localInput(new Date(Date.now() - 60000)) },
          ...(can('trips.read') ? [{ name: 'trip_id', label: 'Trip', type: 'select' as const, required: driver, numeric: true, options: (trips.data ?? []).map((t) => [String(t.id), `${t.reference} → ${t.destination}`] as [string, string]), hint: 'The trip supplies vehicle and driver.' }] : []),
          ...(can('vehicles.read') ? [{ name: 'vehicle_id', label: 'Vehicle (if no trip)', type: 'select' as const, numeric: true, options: vehicles.rows.map((v: any) => [String(v.id), v.registration_number] as [string, string]) }] : []),
          ...(can('drivers.read') ? [{ name: 'driver_id', label: 'Driver (if no trip)', type: 'select' as const, numeric: true, options: drivers.rows.map((d: any) => [String(d.id), d.full_name] as [string, string]) }] : []),
          { name: 'description', label: 'What happened', type: 'textarea', required: true, max: 1000 },
        ]} check={(v): Record<string, string> => (Date.parse(String(v.occurred_at)) > Date.now() ? { occurred_at: 'Cannot be in the future.' } : {})}
          onSubmit={async (b) => { if (b.trip_id) { delete b.vehicle_id; delete b.driver_id; } const i = await api.post<Incident>('incidents', b); go(`incidents/${i.id}`); }} />}
      </PageHead>
      <Card>
        <ResourceList<Incident> path="incidents" caption="Incidents" searchable="Reference or description" empty="No incidents reported."
          filters={[{ name: 'status', label: 'Status', options: STATUSES }, { name: 'severity', label: 'Severity', options: SEVERITY }, { name: 'kind', label: 'Kind', options: KINDS }]}
          columns={() => [
            { head: 'Reference', cell: (i) => <a href={`#/incidents/${i.id}`}>{i.reference}</a> }, { head: 'Occurred', sort: 'occurred_at', cell: (i) => dateTime(i.occurred_at) },
            { head: 'Kind', cell: (i) => label(i.kind) }, { head: 'Description', cell: (i) => i.description }, { head: 'Severity', cell: (i) => <Badge value={i.severity} /> }, { head: 'Status', cell: (i) => <Badge value={i.status} /> },
          ]} />
      </Card>
    </>
  );
}

export function IncidentDetail({ id }: { id: number }) {
  const { api, can, me } = useAuth();
  const people = useLookup('users/assignees', 'users.lookup', 'User');
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const drivers = useLookup('drivers', 'drivers.read', 'Driver');
  const state = useLoad(() => api.get<Detail>(`incidents/${id}`), [id]);
  const post = async (path: string, body: unknown) => { await api.post(path, body); state.reload(); };
  return (
    <Async state={state}>{(i) => (
      <>
        <PageHead title={i.reference} back={['incidents', 'Incidents']}>
          {can('incidents.manage') && i.status === 'open' && <FormButton text="Start investigating" submitLabel="Move to investigating" fields={[{ name: 'status', label: 'New status', type: 'select', required: true, options: options('investigating'), initial: 'investigating' }]} onSubmit={(b) => post(`incidents/${id}/status`, b)} />}
          {can('incidents.manage') && i.status !== 'resolved' && <FormButton text="Resolve" submitLabel="Resolve incident" fields={[{ name: 'resolution', label: 'Resolution', type: 'textarea', required: true, max: 1000 }]} onSubmit={(b) => post(`incidents/${id}/status`, { ...b, status: 'resolved' })} />}
        </PageHead>
        <Card title="Incident"><Facts items={[
          ['Status', <Badge value={i.status} />], ['Severity', <Badge value={i.severity} />], ['Kind', label(i.kind)], ['Occurred', dateTime(i.occurred_at)],
          ['Vehicle', vehicles.name(i.vehicle_id)], ['Driver', drivers.name(i.driver_id)], ['Trip', i.trip_id && can('trips.read') ? <a href={`#/trips/${i.trip_id}`}>Open trip</a> : '—'],
          ['Description', i.description], ['Resolution', dash(i.resolution)], ['Resolved at', dateTime(i.resolved_at)],
        ]} /></Card>
        <Card title="Follow-up actions" actions={can('incidents.manage') && i.status !== 'resolved' && <FormButton text="Add action" submitLabel="Add action" fields={[
          { name: 'description', label: 'Action', type: 'textarea', required: true, max: 500 },
          { name: 'assignee_id', label: 'Assignee', type: 'select', required: true, numeric: true, options: people.rows.map((u: any) => [String(u.id), `${u.full_name} · ${label(u.role)}`]) },
          { name: 'due_date', label: 'Due date', type: 'date', required: true },
        ]} onSubmit={(b) => post(`incidents/${id}/actions`, b)} />}>
          <Table caption="Follow-up actions" rows={i.actions} empty="No follow-up actions." columns={[
            { head: 'Action', cell: (a) => a.description }, { head: 'Assignee', cell: (a) => (a.assignee_id === me?.id ? 'You' : people.name(a.assignee_id)) }, { head: 'Due', cell: (a) => a.due_date },
            { head: 'Status', cell: (a) => <Badge value={a.status} /> }, { head: 'Completion note', cell: (a) => dash(a.completion_note) },
            { head: '', cell: (a) => (a.status === 'open' && (a.assignee_id === me?.id || can('incidents.manage')) ? <CompleteAction id={a.id} done={state.reload} /> : null) },
          ]} />
        </Card>
      </>
    )}</Async>
  );
}

function CompleteAction({ id, done }: { id: number; done: () => void }) {
  const { api } = useAuth();
  return <FormButton text="Complete" title="Complete action" submitLabel="Mark done" fields={[{ name: 'note', label: 'Completion note', type: 'textarea', required: true, max: 500 }]} onSubmit={async (b) => { await api.post(`actions/${id}/complete`, b); done(); }} />;
}

export function MyActions() {
  const [version, setVersion] = useState(0);
  return (
    <>
      <PageHead title="My follow-up actions" />
      <Card>
        <ResourceList<IncidentAction> path="actions/mine" refresh={version} caption="My actions" empty="Nothing is assigned to you."
          filters={[{ name: 'status', label: 'Status', options: options('open', 'done') }]}
          columns={() => [
            { head: 'Action', cell: (a) => a.description }, { head: 'Incident', cell: (a) => <a href={`#/incidents/${a.incident_id}`}>Open incident</a> }, { head: 'Due', sort: 'due_date', cell: (a) => a.due_date },
            { head: 'Status', cell: (a) => <Badge value={a.status} /> }, { head: '', cell: (a) => (a.status === 'open' ? <CompleteAction id={a.id} done={() => setVersion((v: number) => v + 1)} /> : null) },
          ]} />
      </Card>
    </>
  );
}
