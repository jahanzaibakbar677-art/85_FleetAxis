/** MOCK entry point: synthetic data, no network. Tokens and data are kept per tab. */
import { ApiClient, type TokenStore, type Tokens, memoryStore } from './api/client';
import { MOCK_PASSWORD } from './api/mock/db';
import { mockTransport } from './api/mock/mockTransport';
import { mount } from './mount';

function session(): Storage | undefined {
  try { sessionStorage.getItem('probe'); return sessionStorage; } catch { return undefined; }
}
const storage = session();
const KEY = 'fleetaxis.mock.tokens';
const fallback = memoryStore();
const tokens: TokenStore = storage
  ? { get: () => JSON.parse(storage.getItem(KEY) ?? 'null') as Tokens | null, set: (t) => storage.setItem(KEY, JSON.stringify(t)), clear: () => storage.removeItem(KEY) }
  : fallback;
const transport = mockTransport({ latencyMs: 120, storage });

mount(new ApiClient(transport, tokens), KEY, {
  password: MOCK_PASSWORD,
  reset() { transport.reset(); tokens.clear(); window.location.hash = '#/'; window.location.reload(); },
  setOffline(offline) { transport.offline = offline; },
});
