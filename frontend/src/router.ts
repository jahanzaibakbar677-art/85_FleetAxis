import { useEffect, useState } from 'react';

/** Minimal hash router (no routing library is available). Hash URLs also work from file://. */
export function useRoute(): string[] {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean);
}
export const go = (path: string) => { window.location.hash = `#/${path}`; };
