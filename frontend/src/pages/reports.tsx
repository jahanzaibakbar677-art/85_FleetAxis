import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Async, Card, Facts, PageHead, Table, useLoad, useLookup, type Column, type Named } from '../components/ui';
import { amount, dash, label, number, pct } from '../format';
import { toCsv } from '../csv';

type Data = Record<string, any>;
interface Report { key: string; title: string; permission: string; note: string; facts: (d: Data) => [string, string][]; bars?: (d: Data) => [string, number, string][]; table?: (d: Data, vehicles: Named) => { rows: Data[]; columns: [string, (r: Data) => string][] } }
const statusBars = (d: Data): [string, number, string][] => Object.entries(d.status_counts as Record<string, number>).map(([k, v]) => [label(k), v, String(v)]);

const REPORTS: Report[] = [
  { key: 'trips', title: 'Trip performance', permission: 'analytics.operations', note: 'Completion = completed ÷ (completed + cancelled). Delay = late completed ÷ completed.',
    facts: (d) => [['Trips planned', String(d.total_trips)], ['Completion rate', pct(d.completion_rate_pct)], ['On-time rate', pct(d.on_time_rate_pct)], ['Delay rate', pct(d.delay_rate_pct)]], bars: statusBars },
  { key: 'deliveries', title: 'Delivery performance', permission: 'analytics.operations', note: 'Rates cover deliveries with an outcome.',
    facts: (d) => [['Deliveries', String(d.total_deliveries)], ['Success rate', pct(d.success_rate_pct)], ['On time in full', pct(d.on_time_in_full_pct)], ['Unit fill rate', pct(d.unit_fill_rate_pct)], ['Delayed', String(d.delayed_count)]], bars: statusBars },
  { key: 'drivers', title: 'Drivers', permission: 'analytics.operations', note: 'Trips planned in the period.', facts: () => [],
    table: (d) => ({ rows: d.drivers, columns: [['Driver', (r) => r.full_name], ['Trips', (r) => String(r.trips)], ['Completed', (r) => String(r.completed)], ['On-time rate', (r) => pct(r.on_time_rate_pct)], ['Distance km', (r) => number(r.distance_km, 1)], ['Incidents', (r) => String(r.incidents)]] }) },
  { key: 'fleet-utilization', title: 'Fleet utilization', permission: 'analytics.fleet', note: 'Hours on the road ÷ calendar hours in the period.', facts: (d) => [['Fleet utilization', pct(d.fleet_utilization_pct)]],
    bars: (d) => d.vehicles.map((v: Data) => [v.registration_number, Number(v.trip_hours), `${v.trip_hours} h · ${pct(v.utilization_pct)}`]) },
  { key: 'availability', title: 'Availability', permission: 'analytics.fleet', note: '100% minus time under started work orders.', facts: (d) => [['Fleet availability', pct(d.fleet_availability_pct)], ['Downtime hours', String(d.downtime_hours)]],
    table: (d) => ({ rows: d.vehicles, columns: [['Vehicle', (r) => r.registration_number], ['Status', (r) => label(r.status)], ['Downtime h', (r) => r.downtime_hours], ['Availability', (r) => pct(r.availability_pct)]] }) },
  { key: 'fuel', title: 'Fuel', permission: 'analytics.fleet', note: 'Efficiency uses full-tank to full-tank intervals.', facts: (d) => [['Litres', number(d.total_litres, 2)], ['Cost', amount(d.total_cost)], ['Average price / L', dash(d.average_price_per_litre)]],
    table: (d) => ({ rows: d.vehicles, columns: [['Vehicle', (r) => r.registration_number], ['Litres', (r) => number(r.litres, 2)], ['Cost', (r) => amount(r.cost)], ['L/100 km', (r) => dash(r.litres_per_100km)], ['Cost/km', (r) => dash(r.fuel_cost_per_km)]] }) },
  { key: 'maintenance', title: 'Maintenance', permission: 'analytics.maintenance', note: 'Work orders completed in the period; overdue schedules as of now.', facts: (d) => [['Completed work orders', String(d.completed_work_orders)], ['Total cost', amount(d.total_cost)], ['Overdue schedules', String(d.overdue_schedules)]],
    bars: (d) => Object.entries(d.cost_by_kind as Record<string, string>).map(([k, v]) => [label(k), Number(v), amount(v)]),
    table: (d, vehicles) => ({ rows: d.cost_by_vehicle, columns: [['Vehicle', (r) => vehicles.name(r.vehicle_id)], ['Cost', (r) => amount(r.cost)]] }) },
];

export function Reports() {
  const { can } = useAuth();
  const available = REPORTS.filter((r) => can(r.permission));
  const [key, setKey] = useState(available[0]?.key ?? '');
  const [range, setRange] = useState({ date_from: '', date_to: '' });
  const report = available.find((r) => r.key === key);
  const bad = range.date_from && range.date_to && range.date_from > range.date_to;
  return (
    <>
      <PageHead title="Analytics and reports" />
      <div className="tabs" role="tablist">{available.map((r) => <button key={r.key} type="button" role="tab" aria-selected={key === r.key} onClick={() => setKey(r.key)}>{r.title}</button>)}</div>
      <div className="toolbar">
        <label>From<input type="date" value={range.date_from} onChange={(e: any) => setRange({ ...range, date_from: e.target.value })} /></label>
        <label>To<input type="date" value={range.date_to} onChange={(e: any) => setRange({ ...range, date_to: e.target.value })} /></label>
        <span className="hint">Blank means the last 30 days.</span>
      </div>
      {bad ? <p className="notice error" role="alert">“From” must not be after “To”.</p> : report && <View key={report.key} report={report} range={range} />}
    </>
  );
}

function View({ report, range }: { report: Report; range: { date_from: string; date_to: string } }) {
  const { api } = useAuth();
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const state = useLoad(() => api.get<Data>(`analytics/${report.key}`, range), [range.date_from, range.date_to]);
  return (
    <Async state={state}>{(d) => {
      const table = report.table?.(d, vehicles);
      const bars = report.bars?.(d) ?? [];
      const max = Math.max(1, ...bars.map((b) => b[1]));
      const download = () => {
        const rows = table ? [table.columns.map((c) => c[0]), ...table.rows.map((r) => table.columns.map((c) => c[1](r)))] : [['Measure', 'Value'], ...report.facts(d)];
        const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }));
        const a = document.createElement('a'); a.href = url; a.download = `fleetaxis-${report.key}-${d.date_from}-${d.date_to}.csv`; a.click(); URL.revokeObjectURL(url);
      };
      return (
        <Card title={`${report.title}: ${d.date_from} to ${d.date_to}`} actions={<button type="button" onClick={download}>Export CSV</button>}>
          <p className="hint">{report.note} “—” means there is no data.</p>
          <Facts items={report.facts(d)} />
          {bars.length > 0 && <div className="bars">{bars.map(([name, value, text]) => <div className="bar-row" key={name}><span>{name}</span><div className="bar"><i style={{ width: `${(value / max) * 100}%` }} /></div><b>{text}</b></div>)}</div>}
          {table && <Table caption={report.title} rows={table.rows as any[]} empty="No data in this period." columns={table.columns.map(([head, cell]) => ({ head, cell }) as Column<any>)} />}
        </Card>
      );
    }}</Async>
  );
}
