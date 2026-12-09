// Minimal LOCAL stand-in for the React types this app uses. It is NOT @types/react: JSX elements and
// attributes are unchecked. Use `npm run typecheck` (official types) once packages are installed.
export type ReactNode = unknown;
export function useState<T>(initial: T | (() => T)): [T, (next: T | ((old: any) => T)) => void];
export function useEffect(effect: () => void | (() => void), deps?: unknown[]): void;
export function useMemo<T>(make: () => T, deps: unknown[]): T;
export function useCallback<T extends (...args: any[]) => any>(fn: T, deps: unknown[]): T;
export function useRef<T>(initial: T): { current: T };
export function useContext<T>(context: Context<T>): T;
export interface Context<T> { Provider: (props: { value: T; children?: ReactNode }) => any }
export function createContext<T>(value: T): Context<T>;
declare global {
  namespace JSX {
    type Element = any;
    interface ElementChildrenAttribute { children: {} }
    interface IntrinsicAttributes { key?: string | number | null }
    interface IntrinsicElements { [name: string]: any }
  }
}
