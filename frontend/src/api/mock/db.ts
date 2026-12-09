import fixtures from './fixtures.json';
import { ApiError } from '../transport';

// The mock keeps loosely typed rows; public shapes are enforced by the parity test against the backend route table.
export type Row = Record<string, any> & { id: number };
export interface State {
  tables: Record<string, Row[]>;
  sequences: Record<string, number>;
  tokens: Record<string, { user_id: number; kind: 'access' | 'refresh'; version: number; expires: number; revoked: boolean }>;
  versions: Record<number, number>;
  passwords: Record<number, string>;
  failures: Record<number, { count: number; locked_until: number }>;
}

export const MOCK_PASSWORD = 'Mock-pass-2026';
const DAY = 86400000;

/** Moves the synthetic seed so that "live" trips are live relative to now. */
export function freshState(now: Date): State {
  const offset = Math.floor((now.getTime() - Date.parse(fixtures.generated_at)) / 3600000) * 3600000;
  const base = Date.parse(fixtures.generated_at);
  const dayOffset = Math.round((Date.parse(new Date(base + offset).toISOString().slice(0, 10)) - Date.parse(fixtures.generated_at.slice(0, 10))) / DAY);
  const shift = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)) return iso(Date.parse(value) + offset);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return addDays(value, dayOffset);
    return value;
  };
  const tables: Record<string, Row[]> = { refresh_tokens: [] };
  for (const [name, rows] of Object.entries(fixtures.tables as unknown as Record<string, Row[]>)) {
    tables[name] = rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, shift(v)])) as Row);
  }
  // Dates embedded in alert and overdue messages are regenerated from the shifted records.
  for (const alert of tables.alerts ?? []) alert.message = alert.message.replace(/\d{4}-\d{2}-\d{2}/g, (d: string) => addDays(d, dayOffset));
  return { tables, sequences: { ...(fixtures.sequences as Record<string, number>) }, tokens: {}, versions: {}, passwords: {}, failures: {} };
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

export class Db {
  state: State;
  constructor(state: State) { this.state = state; }
  rows(table: string): Row[] { return (this.state.tables[table] ??= []); }
  select(table: string, match: (r: Row) => boolean = () => true): Row[] { return this.rows(table).filter(match); }
  find(table: string, id: number): Row | undefined { return this.rows(table).find((r) => r.id === id); }
  must(table: string, id: number, label: string): Row {
    const row = this.find(table, id);
    if (!row) throw new ApiError(404, 'not_found', `${label} ${id} was not found.`);
    return row;
  }
  insert(table: string, values: Record<string, unknown>): Row {
    const id = (this.state.sequences[table] ?? 0) + 1;
    this.state.sequences[table] = id;
    const row = { id, ...values } as Row;
    this.rows(table).push(row);
    return row;
  }
  unique(table: string, field: string, value: unknown, label: string, except?: number) {
    if (this.rows(table).some((r) => r.id !== except && r[field] === value)) {
      throw new ApiError(409, 'duplicate', `${label} '${value}' already exists.`, { [field]: ['Already in use.'] });
    }
  }
}
