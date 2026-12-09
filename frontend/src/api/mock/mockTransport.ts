/**
 * MOCK adapter: an in-browser imitation of the FleetAxis API over synthetic data.
 * It is not the backend. Nothing here proves anything about Django, the database or real HTTP.
 */
import { ApiError, type ApiRequest, type ApiResponse, type Transport } from '../transport';
import { Db, freshState, iso, MOCK_PASSWORD, type Row, type State } from './db';
import { ROUTES, type Ctx } from './handlers';
import { has } from './permissions';
import { validate } from './schemas';

export interface MockOptions { now?: () => number; latencyMs?: number; storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }
export interface MockTransport extends Transport { reset(): void; failNext: number; offline: boolean }

const KEY = 'fleetaxis.mock.state';
const ACCESS_MS = 15 * 60000, REFRESH_MS = 7 * 86400000;

export function mockTransport({ now = Date.now, latencyMs = 0, storage }: MockOptions = {}): MockTransport {
  const load = (): State => {
    try { const raw = storage?.getItem(KEY); if (raw) return JSON.parse(raw) as State; } catch { /* rebuild */ }
    return freshState(new Date(now()));
  };
  let db = new Db(load());
  const save = () => { try { storage?.setItem(KEY, JSON.stringify(db.state)); } catch { /* memory only */ } };

  const unauthorised = (code: string, message: string) => new ApiError(401, code, message);
  const version = (id: number) => db.state.versions[id] ?? 1;
  const revokeAll = (userId: number) => { db.state.versions[userId] = version(userId) + 1; };

  function issue(user: Row) {
    const make = (kind: 'access' | 'refresh', ttl: number) => {
      const token = `mock.${kind}.${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
      db.state.tokens[token] = { user_id: user.id, kind, version: version(user.id), expires: now() + ttl, revoked: false };
      return token;
    };
    return { access: make('access', ACCESS_MS), refresh: make('refresh', REFRESH_MS), token_type: 'Bearer', expires_in: ACCESS_MS / 1000, user };
  }
  function authenticate(token?: string | null): Row {
    if (!token) throw unauthorised('not_authenticated', 'Authentication credentials were not provided.');
    const t = db.state.tokens[token];
    const user = t && db.find('users', t.user_id);
    if (!t || t.kind !== 'access' || t.expires <= now() || !user?.is_active || t.version !== version(t.user_id)) throw unauthorised('token_invalid', 'Token is invalid or expired.');
    return user;
  }
  function publicRoute(path: string, body: Record<string, any>): ApiResponse | null {
    if (path === 'health') return { status: 200, body: { status: 'ok' } };
    if (path === 'auth/register') {
      validate('Register', body, false);
      const email = String(body.email).trim().toLowerCase();
      checkPassword(body.password);
      db.unique('users', 'email', email, 'Email');
      const user = db.insert('users', { email, full_name: String(body.full_name).trim(), role: 'driver', is_active: false, created_at: iso(now()) });
      db.state.passwords[user.id] = body.password;
      return { status: 201, body: user };
    }
    if (path === 'auth/login') {
      validate('Login', body, false);
      const bad = unauthorised('invalid_credentials', 'Email or password is incorrect.');
      const user = db.select('users', (u) => u.email === String(body.email).trim().toLowerCase())[0];
      if (!user) throw bad;
      const f = (db.state.failures[user.id] ??= { count: 0, locked_until: 0 });
      if (f.locked_until > now()) throw bad;
      if (body.password !== (db.state.passwords[user.id] ?? MOCK_PASSWORD)) {
        f.count += 1;
        if (f.count >= 5) { f.count = 0; f.locked_until = now() + ACCESS_MS; }
        throw bad;
      }
      if (!user.is_active) throw unauthorised('account_inactive', 'Account is not active.');
      db.state.failures[user.id] = { count: 0, locked_until: 0 };
      return { status: 200, body: issue(user) };
    }
    if (path === 'auth/refresh') {
      validate('Refresh', body, false);
      const t = db.state.tokens[body.refresh];
      if (!t || t.kind !== 'refresh' || t.expires <= now()) throw unauthorised('token_invalid', 'Token is invalid or expired.');
      if (t.revoked) { revokeAll(t.user_id); throw unauthorised('token_reused', 'Refresh token was already used.'); }
      const user = db.find('users', t.user_id);
      if (!user?.is_active || t.version !== version(t.user_id)) throw unauthorised('token_invalid', 'Token is no longer valid.');
      t.revoked = true;
      return { status: 200, body: issue(user) };
    }
    return null;
  }
  function checkPassword(p: string) {
    if (p.length < 10 || !/[a-z]/i.test(p) || !/\d/.test(p)) throw new ApiError(400, 'validation_error', 'Password is too weak.', { password: ['Use at least 10 characters with letters and digits.'] });
  }

  function handle({ method, path, query = {}, body, token }: ApiRequest): ApiResponse {
    const data = (body ?? {}) as Record<string, any>;
    if (method === 'GET' ? path === 'health' : ['auth/register', 'auth/login', 'auth/refresh'].includes(path)) return publicRoute(path, data)!;
    const user = authenticate(token);
    if (path === 'auth/logout' && method === 'POST') {
      validate('Refresh', data, false);
      const t = db.state.tokens[data.refresh];
      if (!t || t.kind !== 'refresh' || t.user_id !== user.id) throw unauthorised('token_invalid', 'Token is invalid.');
      t.revoked = true;
      return { status: 204, body: null };
    }
    if (path === 'auth/me/password' && method === 'POST') {
      validate('PasswordChange', data, false);
      if (data.current_password !== (db.state.passwords[user.id] ?? MOCK_PASSWORD)) throw new ApiError(400, 'validation_error', 'Current password is incorrect.', { current_password: ['Incorrect.'] });
      checkPassword(data.new_password);
      db.state.passwords[user.id] = data.new_password;
      revokeAll(user.id);
      return { status: 204, body: null };
    }
    if (path === 'users' && method === 'POST') {
      if (user.role !== 'administrator') throw new ApiError(403, 'permission_denied', `Role '${user.role}' lacks permission 'users.manage'.`);
      validate('UserCreate', data, false);
      checkPassword(data.password);
      const email = String(data.email).trim().toLowerCase();
      db.unique('users', 'email', email, 'Email');
      const created = db.insert('users', { email, full_name: data.full_name, role: data.role, is_active: data.is_active, created_at: iso(now()) });
      db.state.passwords[created.id] = data.password;
      return { status: 201, body: created };
    }
    let id = 0;
    const route = ROUTES.find((r) => {
      if (r.method !== method) return false;
      const m = new RegExp(`^${r.path.replace(':id', '(\\d+)')}$`).exec(path);
      if (m) id = Number(m[1] ?? 0);
      return !!m;
    });
    if (!route) throw new ApiError(404, 'not_found', 'No such endpoint.');
    if (route.permission !== 'authenticated') {
      if (!has(user.role, route.permission)) throw new ApiError(403, 'permission_denied', `Role '${user.role}' lacks permission '${route.permission}'.`);
    }
    if (route.schema) validate(route.schema, data, method === 'PATCH');
    const ctx: Ctx = { db, now: now(), user, id, body: data, query };
    return { status: route.status ?? 200, body: route.run(ctx) };
  }

  const api: MockTransport = {
    mode: 'mock',
    failNext: 0,
    offline: false,
    reset() { storage?.removeItem(KEY); db = new Db(freshState(new Date(now()))); },
    async send(request) {
      if (latencyMs) await new Promise((done) => setTimeout(done, latencyMs));
      if (api.offline) throw new ApiError(0, 'network_error', 'Simulated outage: the mock API is switched off.');
      const snapshot = JSON.stringify(db.state);
      const copy = <T,>(v: T): T => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));
      try {
        const response = handle(copy(request));
        if (request.method !== 'GET') save();
        return { status: response.status, body: copy(response.body) };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        // Business errors roll back. Authentication bookkeeping (lockout, reuse revocation) must persist.
        if (!request.path.startsWith('auth/')) db = new Db(JSON.parse(snapshot));
        else save();
        return { status: error.status, body: { error: { code: error.code, message: error.message, details: error.details } } };
      }
    },
  };
  return api;
}
