import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { User } from '../api/types';
import { ActionButton, Form, FormButton } from '../components/forms';
import { Badge, Card, Facts, PageHead, ResourceList, options } from '../components/ui';
import { label } from '../format';

const ROLES = options('administrator', 'fleet_manager', 'dispatcher', 'driver', 'maintenance_manager', 'operations_analyst');
const DEMO = ['admin', 'fleet', 'dispatch', 'maintenance', 'analyst', 'driver1', 'driver2'];

export function SignIn({ mock }: { mock: { password: string } | null }) {
  const { api, login, notice } = useAuth();
  const [mode, setMode] = useState('login');
  const [requested, setRequested] = useState(false);
  return (
    <main className="signin">
      <section className="card">
        <h1><span className="logo">FA</span> FleetAxis</h1>
        <p className="hint">Fleet, dispatch and logistics management</p>
        {notice && <p className="notice warn" role="status">{notice}</p>}
        {mode === 'login' ? (
          <>
            {requested && <p className="notice success" role="status">Request received. An administrator must activate the account.</p>}
            <Form key="login" submitLabel="Sign in" fields={[{ name: 'email', label: 'Email', type: 'email', required: true }, { name: 'password', label: 'Password', type: 'password', required: true, max: 128 }]}
              onSubmit={(b) => login(String(b.email), String(b.password))} />
            <button type="button" className="link" onClick={() => setMode('register')}>Request a driver account</button>
            {mock && (
              <div className="demo">
                <p><b>Mock demo accounts</b> (synthetic, password <code>{mock.password}</code>)</p>
                <div className="row">{DEMO.map((d) => <ActionButton key={d} text={d} run={() => login(`${d}@example.test`, mock.password)} />)}</div>
              </div>
            )}
          </>
        ) : (
          <>
            <Form key="register" submitLabel="Send request" onCancel={() => setMode('login')} fields={[
              { name: 'full_name', label: 'Full name', required: true, max: 120 }, { name: 'email', label: 'Email', type: 'email', required: true },
              { name: 'password', label: 'Password', type: 'password', required: true, max: 128, hint: 'At least 10 characters with letters and digits.' },
            ]} onSubmit={async (b) => { await api.request('POST', 'auth/register', { body: b, auth: false }); setRequested(true); setMode('login'); }} />
          </>
        )}
      </section>
    </main>
  );
}

export function Profile() {
  const { api, me, reload, logout } = useAuth();
  const [saved, setSaved] = useState(false);
  if (!me) return null;
  return (
    <>
      <PageHead title="My account" />
      <Card title="Profile">
        <Facts items={[['Email', me.email], ['Role', label(me.role)]]} />
        {saved && <p className="notice success" role="status">Profile saved.</p>}
        <Form patch submitLabel="Save name" fields={[{ name: 'full_name', label: 'Full name', required: true, max: 120, initial: me.full_name }]} onSubmit={async (b) => { await api.patch('auth/me', b); setSaved(true); await reload(); }} />
      </Card>
      <Card title="Change password">
        <p className="hint">Changing the password signs you out everywhere.</p>
        <Form submitLabel="Change password" fields={[
          { name: 'current_password', label: 'Current password', type: 'password', required: true, max: 128 }, { name: 'new_password', label: 'New password', type: 'password', required: true, max: 128, hint: 'At least 10 characters with letters and digits.' },
        ]} onSubmit={async (b) => { await api.post('auth/me/password', b); await logout(); }} />
      </Card>
    </>
  );
}

export function Users() {
  const { api, me } = useAuth();
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v: number) => v + 1);
  return (
    <>
      <PageHead title="User administration">
        <FormButton primary text="Add user" submitLabel="Create user" fields={[
          { name: 'full_name', label: 'Full name', required: true, max: 120 }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'password', label: 'Initial password', type: 'password', required: true, max: 128 },
          { name: 'role', label: 'Role', type: 'select', required: true, options: ROLES }, { name: 'is_active', label: 'Active', type: 'checkbox', initial: true },
        ]} onSubmit={async (b) => { await api.post('users', b); bump(); }} />
      </PageHead>
      <Card>
        <ResourceList<User> path="users" refresh={version} caption="Users" searchable="Name or email" empty="No users."
          filters={[{ name: 'role', label: 'Role', options: ROLES }, { name: 'is_active', label: 'Active', options: [['true', 'Yes'], ['false', 'No']] }]}
          columns={() => [
            { head: 'Name', sort: 'full_name', cell: (u) => u.full_name }, { head: 'Email', sort: 'email', cell: (u) => u.email }, { head: 'Role', cell: (u) => label(u.role) },
            { head: 'State', cell: (u) => <Badge value={u.is_active ? 'active' : 'inactive'} tone={u.is_active ? 'good' : 'muted'} /> },
            { head: '', cell: (u) => <FormButton text="Edit" title={`Edit ${u.full_name}`} patch submitLabel="Save" fields={[
              { name: 'full_name', label: 'Full name', required: true, max: 120, initial: u.full_name }, { name: 'role', label: 'Role', type: 'select', required: true, options: ROLES, initial: u.role },
              { name: 'is_active', label: 'Active', type: 'checkbox', initial: u.is_active },
            ]} onSubmit={async (b) => { await api.patch(`users/${u.id}`, b); bump(); }}>{u.id === me?.id ? <p className="hint">You cannot demote or deactivate yourself.</p> : <p className="hint">Changing role or deactivating ends the user's sessions.</p>}</FormButton> },
          ]} />
      </Card>
    </>
  );
}
