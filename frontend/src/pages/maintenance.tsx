import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { Defect, Schedule, Trip, WorkOrder } from '../api/types';
import { ActionButton, FormButton } from '../components/forms';
import { Badge, Card, PageHead, ResourceList, options, useLoad, useLookup } from '../components/ui';
import { amount, label, number } from '../format';

const SEVERITY = options('low', 'medium', 'high', 'critical');

export function Maintenance() {
  const { api, can, me } = useAuth();
  const driver = me?.role === 'driver';
  const tabs = [...(can('maintenance.read') ? [['orders', 'Work orders'], ['schedules', 'Schedules']] : []), ['defects', 'Defects']] as [string, string][];
  const [tab, setTab] = useState(tabs[0]![0]);
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v: number) => v + 1);
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const mine = useLoad(() => (driver ? api.listAll<Trip>('trips') : Promise.resolve([] as Trip[])), []);
  const choices: [string, string][] = driver
    ? [...new Set((mine.data ?? []).map((t) => t.vehicle_id).filter(Boolean))].map((id) => [String(id), `Vehicle #${id}`])
    : vehicles.rows.map((v: any) => [String(v.id), v.registration_number]);
  const post = async (path: string, body: unknown = {}) => { await api.post(path, body); bump(); };
  return (
    <>
      <PageHead title={driver ? 'Vehicle defects' : 'Maintenance'}>
        {tab === 'orders' && can('maintenance.write') && <NewOrder vehicles={choices} done={bump} />}
        {tab === 'schedules' && can('maintenance.write') && <FormButton primary text="Add schedule" submitLabel="Create schedule" fields={[
          { name: 'vehicle_id', label: 'Vehicle', type: 'select', required: true, numeric: true, options: choices }, { name: 'name', label: 'Name', required: true, max: 100 },
          { name: 'interval_days', label: 'Every (days)', type: 'int', min: 1 }, { name: 'interval_km', label: 'Every (km)', type: 'int', min: 1 },
          { name: 'next_due_date', label: 'Next due date', type: 'date' }, { name: 'next_due_km', label: 'Next due at (km)', type: 'decimal', places: 1 },
        ]} check={(v): Record<string, string> => (v.interval_days || v.interval_km ? {} : { interval_days: 'Give an interval in days or km.' })} onSubmit={(b) => post('maintenance/schedules', b)} />}
        {tab === 'defects' && can('defects.report') && <FormButton primary text="Report defect" submitLabel="Report defect" fields={[
          { name: 'vehicle_id', label: 'Vehicle', type: 'select', required: true, numeric: true, options: choices, hint: driver ? 'Vehicles from your trips.' : undefined },
          { name: 'severity', label: 'Severity', type: 'select', required: true, options: SEVERITY, hint: 'High and critical defects block dispatch.' }, { name: 'description', label: 'Description', type: 'textarea', required: true, max: 500 },
        ]} onSubmit={(b) => post('defects', b)} />}
      </PageHead>
      <div className="tabs" role="tablist">{tabs.map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{t}</button>)}</div>
      <Card>
        {tab === 'orders' && <ResourceList<WorkOrder> key="orders" path="maintenance/work-orders" refresh={version} caption="Work orders" searchable="Description" empty="No work orders."
          filters={[{ name: 'status', label: 'Status', options: options('open', 'in_progress', 'completed', 'cancelled') }, { name: 'kind', label: 'Kind', options: options('service', 'repair', 'inspection') }]}
          columns={() => [
            { head: 'Vehicle', cell: (w) => <a href={`#/vehicles/${w.vehicle_id}`}>{vehicles.name(w.vehicle_id)}</a> }, { head: 'Kind', cell: (w) => label(w.kind) }, { head: 'Description', cell: (w) => w.description },
            { head: 'Scheduled', sort: 'scheduled_for', cell: (w) => w.scheduled_for }, { head: 'Cost', sort: 'cost', numeric: true, cell: (w) => amount(w.cost) }, { head: 'Status', cell: (w) => <Badge value={w.status} /> },
            ...(can('maintenance.write') ? [{ head: 'Actions', cell: (w: WorkOrder) => (
              <div className="row">
                {w.status === 'open' && <ActionButton text="Start" run={() => post(`maintenance/work-orders/${w.id}/start`)} />}
                {w.status === 'in_progress' && <FormButton text="Complete" submitLabel="Complete work order" fields={[{ name: 'cost', label: 'Cost', type: 'decimal', places: 2, required: true }, { name: 'service_notes', label: 'Service notes', type: 'textarea', required: true, max: 1000 }]} onSubmit={(b) => post(`maintenance/work-orders/${w.id}/complete`, b)} />}
                {['open', 'in_progress'].includes(w.status) && <FormButton text="Cancel" title="Cancel work order" submitLabel="Cancel work order" fields={[{ name: 'reason', label: 'Reason', required: true, max: 300 }]} onSubmit={(b) => post(`maintenance/work-orders/${w.id}/cancel`, b)} />}
              </div>) }] : []),
          ]} />}
        {tab === 'schedules' && <ResourceList<Schedule> key="schedules" path="maintenance/schedules" refresh={version} caption="Maintenance schedules" searchable="Schedule name" empty="No schedules."
          filters={[{ name: 'is_active', label: 'Active', options: [['true', 'Yes'], ['false', 'No']] }]}
          columns={() => [
            { head: 'Vehicle', cell: (s) => <a href={`#/vehicles/${s.vehicle_id}`}>{vehicles.name(s.vehicle_id)}</a> }, { head: 'Name', sort: 'name', cell: (s) => s.name },
            { head: 'Interval', cell: (s) => [s.interval_days && `${s.interval_days} days`, s.interval_km && `${number(s.interval_km)} km`].filter(Boolean).join(' / ') },
            { head: 'Next due', sort: 'next_due_date', cell: (s) => [s.next_due_date, s.next_due_km && `${number(s.next_due_km, 1)} km`].filter(Boolean).join(' / ') },
            { head: 'State', cell: (s) => (s.is_overdue ? <Badge value="overdue" /> : <Badge value={s.is_active ? 'on time' : 'inactive'} tone={s.is_active ? 'good' : 'muted'} />) },
            ...(can('maintenance.write') ? [{ head: 'Actions', cell: (s: Schedule) => <FormButton text="Edit" title={`Edit ${s.name}`} patch submitLabel="Save" fields={[
              { name: 'next_due_date', label: 'Next due date', type: 'date', initial: s.next_due_date ?? '' }, { name: 'next_due_km', label: 'Next due at (km)', type: 'decimal', places: 1, initial: s.next_due_km ?? '' }, { name: 'is_active', label: 'Active', type: 'checkbox', initial: s.is_active },
            ]} onSubmit={async (b) => { await api.patch(`maintenance/schedules/${s.id}`, b); bump(); }} /> }] : []),
          ]} />}
        {tab === 'defects' && <ResourceList<Defect> key="defects" path="defects" refresh={version} caption="Defects" searchable="Description" empty="No defects reported."
          filters={[{ name: 'status', label: 'Status', options: options('open', 'in_repair', 'resolved', 'dismissed') }, { name: 'severity', label: 'Severity', options: SEVERITY }]}
          columns={() => [
            { head: 'Vehicle', cell: (d) => vehicles.name(d.vehicle_id) }, { head: 'Description', cell: (d) => d.description }, { head: 'Severity', cell: (d) => <Badge value={d.severity} /> },
            { head: 'Reported', sort: 'created_at', cell: (d) => d.created_at.slice(0, 10) }, { head: 'Status', cell: (d) => <Badge value={d.status} /> },
            ...(can('maintenance.write') ? [{ head: 'Actions', cell: (d: Defect) => (d.status === 'open' ? <ActionButton text="Dismiss" confirm="Dismiss this defect?" run={() => post(`defects/${d.id}/dismiss`)} /> : null) }] : []),
          ]} />}
      </Card>
    </>
  );
}

function NewOrder({ vehicles, done }: { vehicles: [string, string][]; done: () => void }) {
  const { api } = useAuth();
  const extra = useLoad(async () => {
    const [defects, schedules] = await Promise.all([api.listAll<Defect>('defects', { status: 'open' }), api.listAll<Schedule>('maintenance/schedules', { is_active: true })]);
    return { defects, schedules };
  }, []);
  const name = (id: number) => vehicles.find(([v]) => v === String(id))?.[1] ?? `#${id}`;
  return <FormButton primary text="New work order" submitLabel="Create work order" fields={[
    { name: 'vehicle_id', label: 'Vehicle', type: 'select', required: true, numeric: true, options: vehicles },
    { name: 'kind', label: 'Kind', type: 'select', required: true, options: options('service', 'repair', 'inspection') },
    { name: 'scheduled_for', label: 'Scheduled for', type: 'date', required: true },
    { name: 'schedule_id', label: 'Maintenance schedule', type: 'select', numeric: true, options: (extra.data?.schedules ?? []).map((s) => [String(s.id), `${name(s.vehicle_id)}: ${s.name}`]) },
    { name: 'description', label: 'Description', type: 'textarea', required: true, max: 500 },
    { name: 'defect_ids', label: 'Open defects to repair', type: 'multi', options: (extra.data?.defects ?? []).map((d) => [String(d.id), `${name(d.vehicle_id)}: ${d.description}`]) },
  ]} onSubmit={async (b) => { await api.post('maintenance/work-orders', b); extra.reload(); done(); }} />;
}
