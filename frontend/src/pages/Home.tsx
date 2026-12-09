import { useAuth } from '../auth/AuthContext';
import type { Alert, Dashboard, Defect, Delivery, Driver, IncidentAction, Schedule, Trip, WorkOrder } from '../api/types';
import { Async, Badge, Card, PageHead, Stat, Table, useLoad, useLookup } from '../components/ui';
import { label } from '../format';
import { AlertTable } from './alerts';
import { TripTable } from './trips';

export function Home() {
  const { me, can } = useAuth();
  if (can('analytics.operations')) return <Operations />;
  if (me?.role === 'maintenance_manager') return <Workshop />;
  return <MyDay />;
}

function Operations() {
  const { api, can } = useAuth();
  const board = useLoad(() => api.get<Dashboard>('analytics/dashboard'), []);
  return (
    <>
      <PageHead title="Operations dashboard"><button type="button" onClick={board.reload}>Refresh</button></PageHead>
      <Async state={board}>{(d) => (
        <>
          <div className="stats">
            <Stat title="Vehicles in fleet" value={d.vehicles_total} href={can('vehicles.read') ? 'vehicles' : undefined} />
            <Stat title="Active trips" value={d.active_trips} href="trips" />
            <Stat title="Scheduled trips" value={d.scheduled_trips} href="trips" />
            <Stat title="Delayed trips" value={d.delayed_trips} tone={d.delayed_trips ? 'warn' : ''} href="trips" />
            <Stat title="Pending deliveries" value={d.pending_deliveries} href="deliveries" />
            <Stat title="Open incidents" value={d.open_incidents} tone={d.open_incidents ? 'bad' : ''} href="incidents" />
            <Stat title="Open work orders" value={d.open_work_orders} href={can('maintenance.read') ? 'maintenance' : undefined} />
            <Stat title="Open alerts" value={d.open_alerts} tone={d.open_alerts ? 'warn' : ''} href={can('alerts.read') ? 'alerts' : undefined} />
          </div>
          <Card title="Vehicle status">
            <div className="bars">{Object.entries(d.vehicle_status_counts).map(([k, v]) => (
              <div className="bar-row" key={k}><span>{label(k)}</span><div className="bar"><i style={{ width: `${(v / Math.max(1, d.vehicles_total)) * 100}%` }} /></div><b>{v}</b></div>
            ))}</div>
          </Card>
        </>
      )}</Async>
      <ActiveTrips />
      <DelayedDeliveries />
      {can('alerts.read') && <OpenAlerts />}
    </>
  );
}

function ActiveTrips() {
  const { api } = useAuth();
  // The API filters on one status at a time.
  const state = useLoad(async () => (await Promise.all(['delayed', 'in_transit', 'dispatched'].map((status) => api.listAll<Trip>('trips', { status })))).flat(), []);
  return <Card title="Active trips" actions={<a href="#/trips">All trips</a>}><Async state={state}>{(rows) => <TripTable rows={rows} empty="No trips are on the road." />}</Async></Card>;
}

function DelayedDeliveries() {
  const { api } = useAuth();
  const state = useLoad(() => api.listAll<Delivery>('deliveries', { is_delayed: true, status: 'pending' }), []);
  const trips = useLookup('trips', 'trips.read', 'Trip');
  const onDelayedTrips = useLoad(async () => {
    const delayed = await api.listAll<Trip>('trips', { status: 'delayed' });
    return (await Promise.all(delayed.map((t) => api.listAll<Delivery>('deliveries', { trip_id: t.id, status: 'pending' })))).flat();
  }, []);
  return (
    <Card title="Delayed deliveries">
      <p className="hint">Pending deliveries that are flagged as delayed or belong to a delayed trip.</p>
      <Async state={state}>{(flagged) => <Async state={onDelayedTrips}>{(late) => (
        <Table caption="Delayed deliveries" empty="No delayed deliveries." rows={[...new Map([...flagged, ...late].map((d) => [d.id, d])).values()]} columns={[
          { head: 'Delivery', cell: (d) => <a href={`#/deliveries/${d.id}`}>{d.reference}</a> },
          { head: 'Trip', cell: (d) => <a href={`#/trips/${d.trip_id}`}>{trips.name(d.trip_id)}</a> },
          { head: 'Recipient', cell: (d) => d.recipient_name },
          { head: 'Flag', cell: (d) => <Badge value={d.is_delayed ? 'delayed' : 'trip delayed'} tone="warn" /> },
        ]} />
      )}</Async>}</Async>
    </Card>
  );
}

function OpenAlerts() {
  const { api } = useAuth();
  const state = useLoad(() => api.list<Alert>('alerts', { status: 'active', page_size: 8 }), []);
  return <Card title="Active alerts" actions={<a href="#/alerts">All alerts</a>}><Async state={state}>{(d) => <AlertTable rows={d.results} reload={state.reload} />}</Async></Card>;
}

/** Maintenance managers cannot call analytics/dashboard, so this page is built from lists. */
function Workshop() {
  const { api } = useAuth();
  const vehicles = useLookup('vehicles', 'vehicles.read', 'Vehicle');
  const state = useLoad(async () => {
    const [open, active, schedules, defects] = await Promise.all([
      api.listAll<WorkOrder>('maintenance/work-orders', { status: 'open' }),
      api.listAll<WorkOrder>('maintenance/work-orders', { status: 'in_progress' }),
      api.listAll<Schedule>('maintenance/schedules', { is_active: true }),
      api.listAll<Defect>('defects', { status: 'open' }),
    ]);
    return { orders: [...active, ...open], overdue: schedules.filter((s) => s.is_overdue), defects };
  }, []);
  return (
    <>
      <PageHead title="Workshop overview" />
      <Async state={state}>{(d) => (
        <>
          <div className="stats">
            <Stat title="Open work orders" value={d.orders.length} href="maintenance" />
            <Stat title="Overdue schedules" value={d.overdue.length} tone={d.overdue.length ? 'bad' : ''} href="maintenance" />
            <Stat title="Open defects" value={d.defects.length} tone={d.defects.length ? 'warn' : ''} href="maintenance" />
          </div>
          <Card title="Work in hand"><Table caption="Work orders" empty="No open work orders." rows={d.orders} columns={[
            { head: 'Vehicle', cell: (w) => <a href={`#/vehicles/${w.vehicle_id}`}>{vehicles.name(w.vehicle_id)}</a> },
            { head: 'Work', cell: (w) => w.description }, { head: 'Scheduled', cell: (w) => w.scheduled_for }, { head: 'Status', cell: (w) => <Badge value={w.status} /> },
          ]} /></Card>
          <Card title="Overdue schedules"><Table caption="Overdue schedules" empty="Nothing is overdue." rows={d.overdue} columns={[
            { head: 'Vehicle', cell: (s) => vehicles.name(s.vehicle_id) }, { head: 'Schedule', cell: (s) => s.name }, { head: 'Reason', cell: (s) => s.overdue_reasons.join(', ') },
          ]} /></Card>
        </>
      )}</Async>
      <OpenAlerts />
    </>
  );
}

/** Drivers have no dashboard or vehicle endpoints: this page uses their own profile, trips and actions. */
function MyDay() {
  const { api } = useAuth();
  const profile = useLoad(() => api.get<Driver>('auth/me/driver'), []);
  const trips = useLoad(() => api.listAll<Trip>('trips', { ordering: '-planned_start' }), []);
  const actions = useLoad(() => api.listAll<IncidentAction>('actions/mine', { status: 'open' }), []);
  return (
    <>
      <PageHead title="My day" />
      <Async state={profile}>{(d) => (
        <div className="stats">
          <Stat title="Availability" value={<Badge value={d.availability} />} />
          <Stat title={`Licence ${d.license_class} expires`} value={d.license_expiry} tone={d.license_state === 'valid' ? '' : 'warn'} />
        </div>
      )}</Async>
      <Card title="My current and upcoming trips" actions={<a href="#/trips">All my trips</a>}>
        <Async state={trips}>{(rows) => <TripTable rows={rows.filter((t) => !['completed', 'cancelled'].includes(t.status)).reverse()} empty="No current or upcoming trips." />}</Async>
      </Card>
      <Card title="My open follow-up actions" actions={<a href="#/actions">All actions</a>}>
        <Async state={actions}>{(rows) => <Table caption="Open actions" empty="Nothing assigned to you." rows={rows} columns={[
          { head: 'Action', cell: (a) => <a href="#/actions">{a.description}</a> }, { head: 'Due', cell: (a) => a.due_date },
        ]} />}</Async>
      </Card>
    </>
  );
}
