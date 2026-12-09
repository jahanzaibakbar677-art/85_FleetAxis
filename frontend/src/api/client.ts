import { ApiError, toApiError, type Method, type Transport } from './transport';
import type { Me, Page, TokenPair } from './types';

export interface Tokens { access: string; refresh: string }
export interface TokenStore { get(): Tokens | null; set(tokens: Tokens): void; clear(): void }
export type Lock = <T>(task: () => Promise<T>) => Promise<T>;
export type Query = Record<string, string | number | boolean | undefined | null>;
export interface Options { query?: Query; body?: unknown | (() => unknown); auth?: boolean }

export function memoryStore(): TokenStore {
  let value: Tokens | null = null;
  return { get: () => value, set: (t) => { value = t; }, clear: () => { value = null; } };
}

/** Tokens are kept in localStorage so that tabs share one refresh chain. */
export function browserStore(key: string): TokenStore {
  const fallback = memoryStore();
  return {
    get() {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as Tokens) : null;
      } catch { return fallback.get(); }
    },
    set(t) {
      fallback.set(t);
      try { localStorage.setItem(key, JSON.stringify(t)); } catch { /* memory only */ }
    },
    clear() {
      fallback.clear();
      try { localStorage.removeItem(key); } catch { /* memory only */ }
    },
  };
}

/** Serialises refreshes across tabs where the Web Locks API exists. */
export function browserLock(name: string): Lock {
  return <T,>(task: () => Promise<T>): Promise<T> => {
    const locks = (globalThis.navigator as { locks?: { request(n: string, cb: () => Promise<T>): Promise<T> } } | undefined)?.locks;
    return locks ? locks.request(name, task) : task();
  };
}

function cleanQuery(query?: Query): Record<string, string> | undefined {
  if (!query) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') out[key] = String(value);
  }
  return out;
}

export class ApiClient {
  readonly transport: Transport;
  readonly tokens: TokenStore;
  private lock: Lock;
  private refreshing: Promise<void> | null = null;
  /** Called when the server ends the session (expired, reused or revoked refresh token). */
  onSessionEnd: (reason: string) => void = () => {};

  constructor(transport: Transport, tokens: TokenStore, lock: Lock = (task) => task()) {
    this.transport = transport;
    this.tokens = tokens;
    this.lock = lock;
  }

  async request<T>(method: Method, path: string, options: Options = {}): Promise<T> {
    const auth = options.auth !== false;
    const attempt = async () => {
      const token = auth ? this.tokens.get()?.access ?? null : null;
      // A body given as a function is rebuilt on retry (logout must send the rotated refresh token).
      const body = typeof options.body === 'function' ? (options.body as () => unknown)() : options.body;
      return { token, response: await this.transport.send({ method, path, query: cleanQuery(options.query), body, token }) };
    };
    let { token, response } = await attempt();
    if (auth && response.status === 401 && token) {
      await this.refresh(token);
      ({ response } = await attempt());
      if (response.status === 401) this.end(toApiError(response).message);
    }
    if (response.status >= 400) throw toApiError(response);
    return response.body as T;
  }

  get<T>(path: string, query?: Query) { return this.request<T>('GET', path, { query }); }
  post<T>(path: string, body: unknown = {}) { return this.request<T>('POST', path, { body }); }
  patch<T>(path: string, body: unknown) { return this.request<T>('PATCH', path, { body }); }

  list<T>(path: string, query?: Query) { return this.get<Page<T>>(path, query); }

  /** Follows pagination; used for id-to-name lookups because records are not embedded. */
  async listAll<T>(path: string, query: Query = {}, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.list<T>(path, { ...query, page, page_size: 100 });
      out.push(...data.results);
      if (out.length >= data.count || data.results.length === 0) break;
    }
    return out;
  }

  async login(email: string, password: string): Promise<Me> {
    const pair = await this.request<TokenPair>('POST', 'auth/login', { body: { email, password }, auth: false });
    this.tokens.set({ access: pair.access, refresh: pair.refresh });
    return this.get<Me>('auth/me');
  }

  async logout(): Promise<void> {
    try {
      if (this.tokens.get()) await this.request('POST', 'auth/logout', { body: () => ({ refresh: this.tokens.get()?.refresh ?? '' }) });
    } catch { /* the local session is cleared regardless */ }
    this.tokens.clear();
  }

  /** Only one refresh runs at a time; concurrent 401s wait for it. Refresh tokens are single use. */
  refresh(staleAccess: string): Promise<void> {
    this.refreshing ??= this.lock(async () => {
      const current = this.tokens.get();
      if (!current) throw new ApiError(401, 'not_authenticated', 'You are signed out.');
      if (current.access !== staleAccess) return; // another request or tab already rotated
      const response = await this.transport.send({ method: 'POST', path: 'auth/refresh', body: { refresh: current.refresh } });
      if (this.tokens.get()?.refresh !== current.refresh) return; // signed out or replaced meanwhile
      if (response.status === 200) {
        const pair = response.body as TokenPair;
        this.tokens.set({ access: pair.access, refresh: pair.refresh });
        return;
      }
      const error = toApiError(response);
      if (response.status === 401) this.end(error.message);
      throw error; // throttling or server faults keep the session
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private end(reason: string) {
    this.tokens.clear();
    this.onSessionEnd(reason);
  }
}
