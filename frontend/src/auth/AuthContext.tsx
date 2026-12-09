import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ApiClient } from '../api/client';
import { ApiError } from '../api/transport';
import type { Me } from '../api/types';

interface Auth {
  api: ApiClient;
  me: Me | null;
  loading: boolean;
  notice: string;
  startupError: string;
  can: (permission: string) => boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}

const Context = createContext<Auth | null>(null);

export function AuthProvider({ api, storageKey, children }: { api: ApiClient; storageKey: string; children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [startupError, setStartupError] = useState('');

  const reload = useCallback(async () => {
    setStartupError('');
    if (!api.tokens.get()) { setMe(null); setLoading(false); return; }
    try {
      setMe(await api.get<Me>('auth/me'));
    } catch (error) {
      // Only a rejected session signs the user out; an unreachable server keeps the tokens.
      if (error instanceof ApiError && error.status === 401) { api.tokens.clear(); setMe(null); }
      else setStartupError(error instanceof Error ? error.message : 'Could not load your session.');
    }
    setLoading(false);
  }, [api]);

  useEffect(() => {
    api.onSessionEnd = (reason: string) => { setMe(null); setNotice(`Your session ended: ${reason} Please sign in again.`); };
    void reload();
    // Follow sign-in and sign-out performed in other tabs.
    const onStorage = (event: StorageEvent) => { if (event.key === storageKey) void reload(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [api, reload, storageKey]);

  const value = useMemo<Auth>(() => ({
    api, me, loading, notice, startupError, reload,
    can: (permission: string) => !!me?.permissions.includes(permission),
    async login(email: string, password: string) { const user = await api.login(email, password); setNotice(''); window.location.hash = '#/'; setMe(user); },
    async logout() { await api.logout(); setNotice(''); window.location.hash = '#/'; setMe(null); },
  }), [api, me, loading, notice, startupError, reload]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAuth(): Auth {
  const value = useContext(Context);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
