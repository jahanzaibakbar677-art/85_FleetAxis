import { createRoot } from 'react-dom/client';
import { App, type MockControls } from './App';
import type { ApiClient } from './api/client';
import { AuthProvider } from './auth/AuthContext';

export function mount(api: ApiClient, storageKey: string, mock: MockControls | null) {
  createRoot(document.getElementById('root')!).render(<AuthProvider api={api} storageKey={storageKey}><App mock={mock} /></AuthProvider>);
}
