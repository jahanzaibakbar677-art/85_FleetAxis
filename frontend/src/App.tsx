import { useEffect, useState, type ReactNode } from 'react';
import { useAuth } from './auth/AuthContext';
import { Empty, ErrorBox, Loading } from './components/ui';
import { label } from './format';
import { navigation, resolve } from './navigation';
import { Profile, SignIn, Users } from './pages/account';
import { Alerts } from './pages/alerts';
import { Costs } from './pages/costs';
import { DriverDetail, Drivers, VehicleDetail, Vehicles } from './pages/fleet';
import { Home } from './pages/Home';
import { IncidentDetail, Incidents, MyActions } from './pages/incidents';
import { Maintenance } from './pages/maintenance';
import { Reports } from './pages/reports';
import { DeliveryDetail, Deliveries, TripDetail, Trips } from './pages/trips';
import { useRoute } from './router';

export interface MockControls { password: string; reset: () => void; setOffline: (offline: boolean) => void }

const PAGES: Record<string, { list: () => ReactNode; detail?: (id: number) => ReactNode }> = {
  '': { list: () => <Home /> }, vehicles: { list: () => <Vehicles />, detail: (id) => <VehicleDetail id={id} /> }, drivers: { list: () => <Drivers />, detail: (id) => <DriverDetail id={id} /> },
  trips: { list: () => <Trips />, detail: (id) => <TripDetail id={id} /> }, deliveries: { list: () => <Deliveries />, detail: (id) => <DeliveryDetail id={id} /> },
  maintenance: { list: () => <Maintenance /> }, costs: { list: () => <Costs /> }, incidents: { list: () => <Incidents />, detail: (id) => <IncidentDetail id={id} /> },
  actions: { list: () => <MyActions /> }, alerts: { list: () => <Alerts /> }, reports: { list: () => <Reports /> }, users: { list: () => <Users /> }, account: { list: () => <Profile /> },
};

export function App({ mock }: { mock: MockControls | null }) {
  const { me, loading, startupError, reload, logout, can } = useAuth();
  const route = useRoute();
  const [menu, setMenu] = useState(false);
  const path = route.join('/');
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [path]);

  let body: ReactNode;
  if (loading) body = <Loading what="Restoring your session" />;
  else if (startupError) body = <main className="signin"><section className="card"><ErrorBox error={new Error(startupError)} retry={() => void reload()} /><button type="button" onClick={() => void logout()}>Sign out</button></section></main>;
  else if (!me) body = <SignIn mock={mock} />;
  else {
    const items = navigation(can, me.role);
    const target = resolve(route, can);
    const page = PAGES[target.section];
    body = (
      <div className="shell">
        <header className="topbar">
          <button type="button" className="menu" aria-expanded={menu} aria-controls="nav" onClick={() => setMenu(!menu)}>☰ Menu</button>
          <a className="brand" href="#/"><span className="logo">FA</span> FleetAxis</a>
          <div className="who"><a href="#/account">{me.full_name}<small>{label(me.role)}</small></a><button type="button" onClick={() => void logout()}>Sign out</button></div>
        </header>
        <nav id="nav" className={menu ? 'open' : ''} aria-label="Main">
          {items.map((i) => <a key={i.section} href={`#/${i.section}`} aria-current={route[0] === i.section || (!route.length && !i.section) ? 'page' : undefined}>{i.label}</a>)}
        </nav>
        <main key={`${me.id}:${path}`}>
          {target.status === 'forbidden' ? <Empty>Your role does not have access to this page. <a href="#/">Go home</a></Empty>
            : target.status === 'missing' || !page ? <Empty>Page not found. <a href="#/">Go home</a></Empty>
            : target.id !== null ? page.detail!(target.id) : page.list()}
        </main>
      </div>
    );
  }
  return <>{mock && <MockBanner mock={mock} />}{body}</>;
}

function MockBanner({ mock }: { mock: MockControls }) {
  const [offline, setOffline] = useState(false);
  return (
    <div className="mockbar" role="note">
      <span><b>MOCK MODE</b> · synthetic data in this browser tab · not connected to the FleetAxis backend</span>
      <span className="row">
        <label className="check"><input type="checkbox" checked={offline} onChange={(e: any) => { setOffline(e.target.checked); mock.setOffline(e.target.checked); }} /> Simulate outage</label>
        <button type="button" onClick={mock.reset}>Reset data</button>
      </span>
    </div>
  );
}
