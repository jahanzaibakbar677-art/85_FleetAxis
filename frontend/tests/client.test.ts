import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, memoryStore } from '../src/api/client';
import { httpTransport } from '../src/api/httpTransport';
import type { ApiRequest, Transport } from '../src/api/transport';
import { failure, json } from './support';

function scripted(handler: (r: ApiRequest) => ReturnType<typeof json>) {
  const seen: ApiRequest[] = [];
  const transport: Transport = { mode: 'mock', async send(r) { seen.push(r); await new Promise((d) => setTimeout(d, 5)); return handler(r); } };
  const tokens = memoryStore();
  tokens.set({ access: 'old', refresh: 'r1' });
  return { api: new ApiClient(transport, tokens), tokens, seen };
}
const expired = json(401, { error: { code: 'token_invalid', message: 'expired', details: {} } });
const rotating = (r: ApiRequest) => (r.path === 'auth/refresh' ? json(200, { access: 'new', refresh: 'r2' }) : r.token === 'new' ? json(200, { ok: true }) : expired);

test('concurrent 401 responses cause exactly one refresh and are retried', async () => {
  const { api, tokens, seen } = scripted(rotating);
  await Promise.all([api.get('a'), api.get('b'), api.get('c')]);
  assert.equal(seen.filter((r) => r.path === 'auth/refresh').length, 1);
  assert.deepEqual(tokens.get(), { access: 'new', refresh: 'r2' });
});

test('a rejected refresh ends the session', async () => {
  const { api, tokens } = scripted(() => expired);
  let ended = '';
  api.onSessionEnd = (reason) => { ended = reason; };
  assert.equal((await failure(api.get('a'))).status, 401);
  assert.equal(tokens.get(), null);
  assert.equal(ended, 'expired');
});

test('a throttled refresh keeps the session', async () => {
  const { api, tokens } = scripted((r) => (r.path === 'auth/refresh' ? json(429, { error: { code: 'throttled', message: 'slow down' } }) : expired));
  assert.equal((await failure(api.get('a'))).status, 429);
  assert.equal(tokens.get()?.refresh, 'r1');
});

test('logout after an expired access token sends the rotated refresh token', async () => {
  const { api, tokens, seen } = scripted(rotating);
  await api.logout();
  const logouts = seen.filter((r) => r.path === 'auth/logout');
  assert.deepEqual(logouts.map((r) => (r.body as { refresh: string }).refresh), ['r1', 'r2']);
  assert.equal(tokens.get(), null);
});

test('empty query values are dropped and listAll follows pages', async () => {
  const { api, seen } = scripted((r) => json(200, { count: 3, page: Number(r.query?.page), page_size: 100, results: r.query?.page === '1' ? [1, 2] : [3] }));
  assert.deepEqual(await api.listAll('things', { search: '', status: undefined, flag: false }), [1, 2, 3]);
  assert.deepEqual(seen[0]!.query, { flag: 'false', page: '1', page_size: '100' });
});

test('the HTTP adapter builds same-origin requests and reports failures honestly', async () => {
  let call: [string, RequestInit] | null = null;
  const ok = httpTransport('/api/v1', (async (url: string, init: RequestInit) => { call = [url, init]; return new Response(null, { status: 204 }); }) as unknown as typeof fetch);
  assert.deepEqual(await ok.send({ method: 'POST', path: 'auth/logout', body: { refresh: 'x' }, token: 'abc' }), { status: 204, body: null });
  assert.equal(call![0], '/api/v1/auth/logout');
  assert.equal((call![1].headers as Record<string, string>).Authorization, 'Bearer abc');
  const html = httpTransport('/api/v1', (async () => new Response('<h1>oops</h1>', { status: 500 })) as unknown as typeof fetch);
  assert.equal(((await html.send({ method: 'GET', path: 'health' })).body as any).error.code, 'bad_response');
  const down = httpTransport('/api/v1', (async () => { throw new TypeError('refused'); }) as unknown as typeof fetch);
  assert.equal((await failure(down.send({ method: 'GET', path: 'health' }))).code, 'network_error');
});
