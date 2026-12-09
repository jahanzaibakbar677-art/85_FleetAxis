/** Copy of the backend matrix (fleet/core/permissions.py), used only by the mock adapter. */
const MATRIX: Record<string, string> = {
  'users.manage': '', 'users.lookup': 'FM D MM', 'vehicles.read': 'FM D MM OA', 'vehicles.write': 'FM',
  'vehicles.status': 'FM MM', 'drivers.read': 'FM D OA', 'drivers.write': 'FM', 'trips.read': 'FM D DR OA',
  'trips.plan': 'FM D', 'trips.progress': 'D DR', 'deliveries.read': 'FM D DR OA', 'deliveries.manage': 'FM D',
  'deliveries.record': 'D DR', 'maintenance.read': 'FM D MM OA', 'maintenance.write': 'MM',
  'defects.read': 'FM D MM DR OA', 'defects.report': 'FM MM DR', 'fuel.read': 'FM DR OA', 'fuel.write': 'FM DR',
  'expenses.read': 'FM D DR OA', 'expenses.write': 'FM D DR', 'incidents.read': 'FM D DR MM OA',
  'incidents.report': 'FM D DR MM', 'incidents.manage': 'FM D MM', 'actions.complete': 'FM D DR MM OA',
  'alerts.read': 'FM D MM OA', 'alerts.manage': 'FM D MM', 'analytics.fleet': 'FM OA',
  'analytics.operations': 'FM D OA', 'analytics.maintenance': 'FM MM OA',
};
const SHORT: Record<string, string> = { administrator: 'A', fleet_manager: 'FM', dispatcher: 'D', driver: 'DR', maintenance_manager: 'MM', operations_analyst: 'OA' };

export const has = (role: string, permission: string) => role === 'administrator' || (MATRIX[permission] ?? '').split(' ').includes(SHORT[role] ?? '?');
export const permissionsFor = (role: string) => Object.keys(MATRIX).filter((p) => has(role, p)).sort();
