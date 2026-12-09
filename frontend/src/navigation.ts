/** Navigation and route guards derive from `permissions` returned by auth/me. The server stays authoritative. */
export interface NavItem { section: string; label: string; needs: string[]; detail?: string }

const ITEMS: NavItem[] = [
  { section: '', label: 'Home', needs: [] },
  { section: 'vehicles', label: 'Vehicles', needs: ['vehicles.read'], detail: 'vehicles.read' },
  { section: 'drivers', label: 'Drivers', needs: ['drivers.read'], detail: 'drivers.read' },
  { section: 'trips', label: 'Trips and dispatch', needs: ['trips.read'], detail: 'trips.read' },
  { section: 'deliveries', label: 'Deliveries', needs: ['deliveries.read'], detail: 'deliveries.read' },
  { section: 'maintenance', label: 'Maintenance', needs: ['maintenance.read', 'defects.read'] },
  { section: 'costs', label: 'Fuel and expenses', needs: ['fuel.read', 'expenses.read'] },
  { section: 'incidents', label: 'Incidents', needs: ['incidents.read'], detail: 'incidents.read' },
  { section: 'actions', label: 'My actions', needs: ['actions.complete'] },
  { section: 'alerts', label: 'Alerts', needs: ['alerts.read'] },
  { section: 'reports', label: 'Reports', needs: ['analytics.operations', 'analytics.fleet', 'analytics.maintenance'] },
  { section: 'users', label: 'Users', needs: ['users.manage'] },
];
type Can = (permission: string) => boolean;
const allowed = (item: NavItem, can: Can) => !item.needs.length || item.needs.some(can);

export function navigation(can: Can, role: string): NavItem[] {
  return ITEMS.filter((i) => allowed(i, can)).map((i) => {
    if (role !== 'driver') return i;
    const renamed: Record<string, string> = { trips: 'My trips', maintenance: 'Defects' };
    return { ...i, label: renamed[i.section] ?? i.label };
  });
}

export function resolve(route: string[], can: Can): { status: 'ok' | 'forbidden' | 'missing'; section: string; id: number | null } {
  const [section = '', rawId, extra] = route;
  const item = section === 'account' ? { section, label: '', needs: [] } as NavItem : ITEMS.find((i) => i.section === section);
  if (!item || extra !== undefined || (rawId !== undefined && (!item.detail || !/^\d+$/.test(rawId)))) return { status: 'missing', section, id: null };
  const ok = allowed(item, can) && (rawId === undefined || can(item.detail!));
  return { status: ok ? 'ok' : 'forbidden', section, id: rawId === undefined ? null : Number(rawId) };
}
