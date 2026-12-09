import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { Expense, FuelRecord, Trip } from '../api/types';
import { FormButton } from '../components/forms';
import { Card, PageHead, ResourceList, options, useLoad, useLookup } from '../components/ui';
import { amount, dateTime, label, localInput, number } from '../format';
import type { Field } from '../validation';

const CATEGORIES = options('toll', 'parking', 'allowance', 'loading', 'other');

export const expenseFields = (): Field[] => [
  { name: 'category', label: 'Category', type: 'select', required: true, options: CATEGORIES },
  { name: 'amount', label: 'Amount', type: 'decimal', places: 2, min: 0.01, required: true },
  { name: 'incurred_at', label: 'Incurred at', type: 'datetime', required: true, initial: localInput(new Date()) },
  { name: 'description', label: 'Description', required: true, max: 300 },
];

export function Costs() {
  const { api, can, me } = useAuth();
  const driver = me?.role === 'driver';
  const [tab, setTab] = useState(can('fuel.read') ? 'fuel' : 'expenses');
  const [version, setVersion] = useState(0);
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const trips = useLoad(() => api.listAll<Trip>('trips', { ordering: '-planned_start' }), [version]);
  const rows = trips.data ?? [];
  const tripName = (id: number | null) => (id ? rows.find((t) => t.id === id)?.reference ?? `Trip #${id}` : '—');
  // Drivers have no vehicle endpoint: their choices come from their own trips.
  const vehicleChoices: [string, string][] = driver
    ? [...new Set(rows.map((t) => t.vehicle_id).filter(Boolean))].map((id) => [String(id), `Vehicle #${id}`])
    : vehicles.rows.map((v: any) => [String(v.id), v.registration_number]);
  const tripChoices = (list: Trip[]): [string, string][] => list.map((t) => [String(t.id), `${t.reference} · vehicle ${vehicles.name(t.vehicle_id)}`]);
  const done = async () => { setVersion((v: number) => v + 1); };
  const fuelFields: Field[] = [
    { name: 'vehicle_id', label: 'Vehicle', type: 'select', required: true, numeric: true, options: vehicleChoices },
    { name: 'trip_id', label: 'Trip', type: 'select', required: driver, numeric: true, options: tripChoices(rows.filter((t) => t.vehicle_id)) },
    { name: 'filled_at', label: 'Filled at', type: 'datetime', required: true, initial: localInput(new Date()) },
    { name: 'litres', label: 'Litres', type: 'decimal', places: 2, min: 0.01, required: true },
    { name: 'total_cost', label: 'Total cost', type: 'decimal', places: 2, min: 0.01, required: true },
    { name: 'odometer_km', label: 'Odometer (km)', type: 'decimal', places: 1, required: true },
    { name: 'station', label: 'Station', required: true, max: 100 },
    { name: 'receipt_reference', label: 'Receipt reference', required: true, max: 60 },
    { name: 'is_full_tank', label: 'Tank filled completely', type: 'checkbox', initial: true },
  ];
  const tabs = [can('fuel.read') && 'fuel', can('expenses.read') && 'expenses'].filter(Boolean) as string[];
  return (
    <>
      <PageHead title="Fuel and expenses">
        {tab === 'fuel' && can('fuel.write') && <FormButton primary text="Record fuel" submitLabel="Save fuel record" fields={fuelFields}
          check={(v): Record<string, string> => { const t = rows.find((x) => String(x.id) === v.trip_id); return t && String(t.vehicle_id) !== v.vehicle_id ? { trip_id: 'This trip used a different vehicle.' } : {}; }}
          onSubmit={async (b) => { await api.post('fuel', b); await done(); }} />}
        {tab === 'expenses' && can('expenses.write') && <FormButton primary text="Add expense" submitLabel="Add expense"
          fields={[{ name: 'trip_id', label: 'Trip', type: 'select', required: true, numeric: true, options: tripChoices(rows.filter((t) => !(['draft', 'cancelled'].includes(t.status) && !t.actual_start))) }, ...expenseFields()]}
          onSubmit={async (b) => { await api.post('expenses', b); await done(); }} />}
      </PageHead>
      <div className="tabs" role="tablist">{tabs.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t === 'fuel' ? 'Fuel transactions' : 'Trip expenses'}</button>)}</div>
      <Card>
        {tab === 'fuel' ? (
          <ResourceList<FuelRecord> key="fuel" path="fuel" refresh={version} caption="Fuel transactions" searchable="Station or receipt" empty="No fuel transactions."
            filters={driver ? [] : [{ name: 'vehicle_id', label: 'Vehicle', options: vehicleChoices }]}
            columns={() => [
              { head: 'Filled', sort: 'filled_at', cell: (f) => dateTime(f.filled_at) }, { head: 'Vehicle', cell: (f) => vehicles.name(f.vehicle_id) }, { head: 'Trip', cell: (f) => tripName(f.trip_id) },
              { head: 'Litres', numeric: true, cell: (f) => number(f.litres, 2) }, { head: 'Cost', sort: 'total_cost', numeric: true, cell: (f) => amount(f.total_cost) },
              { head: 'Odometer', sort: 'odometer_km', numeric: true, cell: (f) => number(f.odometer_km, 1) }, { head: 'Station', cell: (f) => f.station }, { head: 'Receipt', cell: (f) => f.receipt_reference }, { head: 'Full', cell: (f) => (f.is_full_tank ? 'Yes' : 'No') },
            ]} />
        ) : (
          <ResourceList<Expense> key="expenses" path="expenses" refresh={version} caption="Trip expenses" searchable="Description" empty="No expenses."
            filters={[{ name: 'category', label: 'Category', options: CATEGORIES }]}
            columns={() => [
              { head: 'Incurred', sort: 'incurred_at', cell: (e) => dateTime(e.incurred_at) }, { head: 'Trip', cell: (e) => <a href={`#/trips/${e.trip_id}`}>{tripName(e.trip_id)}</a> },
              { head: 'Category', cell: (e) => label(e.category) }, { head: 'Description', cell: (e) => e.description }, { head: 'Amount', sort: 'amount', numeric: true, cell: (e) => amount(e.amount) },
            ]} />
        )}
      </Card>
    </>
  );
}
