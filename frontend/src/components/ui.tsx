import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../api/transport';
import { label } from '../format';

export function useLoad<T>(task: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: ApiError | Error | null; loading: boolean }>({ data: null, error: null, loading: true });
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const mine = ++sequence.current; // late responses from an earlier filter are ignored
    setState((s: { data: T | null }) => ({ data: s.data, error: null, loading: true }));
    task().then(
      (data) => { if (mine === sequence.current) setState({ data, error: null, loading: false }); },
      (error: Error) => { if (mine === sequence.current) setState({ data: null, error, loading: false }); },
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); return () => { sequence.current += 1; }; }, [reload]);
  return { ...state, reload };
}

export interface Named { name: (id: number | null) => string; rows: any[] }
/** Records reference each other by id. Names are looked up only where the role may read that resource. */
export function useLookup(path: 'vehicles' | 'drivers' | 'trips' | 'users/assignees', permission: string, noun: string): Named {
  const { api, can } = useAuth();
  const allowed = can(permission);
  const { data } = useLoad<any[]>(() => (!allowed ? Promise.resolve([]) : path === 'users/assignees' ? api.get<any[]>(path) : api.listAll<any>(path)), [allowed, path]);
  const rows = data ?? [];
  return {
    rows,
    name(id: number | null) {
      if (id === null || id === undefined) return '—';
      const row = rows.find((r: any) => r.id === id);
      return row ? row.registration_number ?? row.full_name ?? row.reference : `${noun} #${id}`;
    },
  };
}

export function ErrorBox({ error, retry }: { error: Error; retry?: () => void }) {
  const api = error instanceof ApiError ? error : null;
  const blockers = (api?.details.blockers ?? []) as { code: string; message: string }[];
  const fields = api?.code === 'validation_error' || api?.code === 'duplicate' ? Object.entries(api.details) : [];
  const pending = (api?.details.pending_deliveries ?? []) as string[];
  return (
    <div className="notice error" role="alert">
      <strong>{api?.status === 403 ? 'Not permitted. ' : ''}{error.message}</strong>
      {blockers.length > 0 && <ul>{blockers.map((b, i) => <li key={i}>{b.message}</li>)}</ul>}
      {fields.length > 0 && <ul>{fields.map(([k, v]) => <li key={k}>{label(k)}: {Array.isArray(v) ? v.join(' ') : JSON.stringify(v)}</li>)}</ul>}
      {pending.length > 0 && <p>Pending: {pending.join(', ')}</p>}
      {retry && <button type="button" onClick={retry}>Try again</button>}
    </div>
  );
}

export const Loading = ({ what = 'Loading' }: { what?: string }) => <div className="loading" role="status"><span className="spinner" aria-hidden="true" />{what}…</div>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Async<T>({ state, children }: { state: { data: T | null; error: Error | null; loading: boolean; reload: () => void }; children: (data: T) => ReactNode }) {
  if (state.error) return <ErrorBox error={state.error} retry={state.reload} />;
  if (state.data === null) return <Loading />;
  return <>{children(state.data)}</>;
}

const TONES: Record<string, string> = {
  good: 'available completed delivered resolved valid done active_ok',
  info: 'scheduled dispatched in_transit on_trip in_progress investigating acknowledged',
  warn: 'delayed partial expiring in_maintenance in_repair pending open medium warning on_leave active',
  bad: 'failed expired out_of_service critical high unavailable suspended terminated overdue',
};
export function Badge({ value, tone }: { value: string; tone?: string }) {
  const found = tone ?? Object.keys(TONES).find((k) => TONES[k]!.split(' ').includes(value)) ?? 'muted';
  return <span className={`badge ${found}`}>{label(value)}</span>;
}

export function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && <header><h2>{title}</h2><div className="row">{actions}</div></header>}
      {children}
    </section>
  );
}
export const PageHead = ({ title, back, children }: { title: string; back?: [string, string]; children?: ReactNode }) => (
  <div className="page-head">
    <div>{back && <a className="back" href={`#/${back[0]}`}>← {back[1]}</a>}<h1>{title}</h1></div>
    <div className="row">{children}</div>
  </div>
);
export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="facts">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
);
export const Stat = ({ title, value, tone, href }: { title: string; value: ReactNode; tone?: string; href?: string }) => {
  const body = <><span className="stat-title">{title}</span><span className="stat-value">{value}</span></>;
  return href ? <a className={`stat ${tone ?? ''}`} href={`#/${href}`}>{body}</a> : <div className={`stat ${tone ?? ''}`}>{body}</div>;
};

export interface Column<T> { head: string; cell: (row: T) => ReactNode; sort?: string; numeric?: boolean }
export function Table<T extends { id?: number }>({ columns, rows, empty = 'No records.', ordering, onSort, caption }: {
  columns: Column<T>[]; rows: T[]; empty?: string; ordering?: string; onSort?: (field: string) => void; caption: string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{columns.map((c) => (
          <th key={c.head} className={c.numeric ? 'num' : ''} aria-sort={c.sort && ordering?.replace('-', '') === c.sort ? (ordering.startsWith('-') ? 'descending' : 'ascending') : undefined}>
            {c.sort && onSort ? <button type="button" className="sort" onClick={() => onSort(c.sort!)}>{c.head}{ordering === c.sort ? ' ▲' : ordering === `-${c.sort}` ? ' ▼' : ''}</button> : c.head}
          </th>))}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row.id ?? i}>{columns.map((c) => <td key={c.head} data-label={c.head} className={c.numeric ? 'num' : ''}>{c.cell(row)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export interface Filter { name: string; label: string; options?: [string, string][]; type?: 'date' }
/** Server-side search, filtering, ordering and pagination using only the parameters the backend documents. */
export function ResourceList<T extends { id: number }>({ path, columns, filters = [], searchable, caption, empty, refresh = 0, fixed = {}, pageSize = 10 }: {
  path: string; columns: (reload: () => void) => Column<T>[]; filters?: Filter[]; searchable?: string; caption: string; empty?: string; refresh?: number; fixed?: Record<string, string | number>; pageSize?: number;
}) {
  const { api } = useAuth();
  const [page, setPage] = useState(1);
  const [ordering, setOrdering] = useState('');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  useEffect(() => {
    if (draft.trim() === search) return; // otherwise the timer would reset the page shortly after mounting
    const t = setTimeout(() => { setSearch(draft.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [draft, search]);
  const state = useLoad(() => api.list<T>(path, { ...fixed, ...chosen, search, ordering, page, page_size: pageSize }), [path, JSON.stringify(fixed), JSON.stringify(chosen), search, ordering, page, refresh]);
  // A deletion or filter elsewhere can leave the page out of range.
  useEffect(() => { if (state.data && !state.data.results.length && page > 1) setPage(1); }, [state.data, page]);
  const filtered = search || Object.values(chosen).some(Boolean);
  return (
    <div>
      {(searchable || filters.length > 0) && (
        <div className="toolbar">
          {searchable && <label>Search<input type="search" value={draft} placeholder={searchable} onChange={(e: any) => setDraft(e.target.value)} /></label>}
          {filters.map((f) => (
            <label key={f.name}>{f.label}
              {f.options ? (
                <select value={chosen[f.name] ?? ''} onChange={(e: any) => { setChosen({ ...chosen, [f.name]: e.target.value }); setPage(1); }}>
                  <option value="">All</option>{f.options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
              ) : <input type={f.type ?? 'text'} value={chosen[f.name] ?? ''} onChange={(e: any) => { setChosen({ ...chosen, [f.name]: e.target.value }); setPage(1); }} />}
            </label>
          ))}
          {filtered ? <button type="button" onClick={() => { setDraft(''); setSearch(''); setChosen({}); setPage(1); }}>Clear</button> : null}
        </div>
      )}
      <Async state={state}>{(data) => (
        <>
          <div className={state.loading ? 'stale' : ''}>
            <Table caption={caption} columns={columns(state.reload)} rows={data.results} ordering={ordering} empty={filtered ? 'Nothing matches these filters.' : empty}
              onSort={(f) => { setOrdering(ordering === f ? `-${f}` : f); setPage(1); }} />
          </div>
          <div className="pager">
            <span>{data.count} record{data.count === 1 ? '' : 's'} · page {data.page} of {Math.max(1, Math.ceil(data.count / data.page_size))}</span>
            <div className="row">
              <button type="button" disabled={page <= 1 || state.loading} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" disabled={page * data.page_size >= data.count || state.loading} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </div>
        </>
      )}</Async>
    </div>
  );
}

export const options = (...values: string[]): [string, string][] => values.map((v) => [v, label(v)]);
