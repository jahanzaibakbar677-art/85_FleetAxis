import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { Alert } from '../api/types';
import { ActionButton } from '../components/forms';
import { Badge, Card, PageHead, ResourceList, Table, options, type Column } from '../components/ui';
import { dateTime, label } from '../format';

function useColumns(reload: () => void): Column<Alert>[] {
  const { api, can } = useAuth();
  const link = (a: Alert) => {
    const [path, permission] = a.entity_type === 'trip' ? ['trips', 'trips.read'] : a.entity_type === 'driver' ? ['drivers', 'drivers.read'] : ['vehicles', 'vehicles.read'];
    return can(permission!) ? <a href={`#/${path}/${a.entity_id}`}>{a.message}</a> : a.message;
  };
  return [
    { head: 'Severity', cell: (a) => <Badge value={a.severity} /> }, { head: 'Alert', cell: link }, { head: 'Kind', cell: (a) => label(a.kind) },
    { head: 'Raised', sort: 'created_at', cell: (a) => dateTime(a.created_at) }, { head: 'Status', cell: (a) => <Badge value={a.status} tone={a.status === 'active' ? 'warn' : undefined} /> },
    ...(can('alerts.manage') ? [{ head: '', cell: (a: Alert) => (a.status === 'active' ? <ActionButton text="Acknowledge" run={async () => { await api.post(`alerts/${a.id}/acknowledge`); reload(); }} /> : null) }] : []),
  ];
}

export function AlertTable({ rows, reload }: { rows: Alert[]; reload: () => void }) {
  return <Table caption="Alerts" rows={rows} empty="No active alerts." columns={useColumns(reload)} />;
}

export function Alerts() {
  const { api, can } = useAuth();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState('');
  const columns = useColumns(() => setVersion((v: number) => v + 1));
  return (
    <>
      <PageHead title="Operational alerts">
        {can('alerts.manage') && <ActionButton text="Re-check conditions" run={async () => { const r = await api.post<{ created: number; resolved: number; open: number }>('alerts/refresh'); setResult(`${r.created} new, ${r.resolved} resolved, ${r.open} conditions open.`); setVersion((v: number) => v + 1); }} />}
      </PageHead>
      {result && <p className="notice success" role="status">{result}</p>}
      <Card>
        <ResourceList<Alert> path="alerts" refresh={version} caption="Alerts" searchable="Message" empty="No alerts."
          filters={[{ name: 'status', label: 'Status', options: options('active', 'acknowledged', 'resolved') }, { name: 'severity', label: 'Severity', options: options('warning', 'critical') }, { name: 'kind', label: 'Kind', options: options('license_expired', 'license_expiring', 'maintenance_overdue', 'trip_delayed') }]}
          columns={() => columns} />
      </Card>
    </>
  );
}
