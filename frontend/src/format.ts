export const label = (value: string | null | undefined) => (value ? value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—');
export const dash = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : String(value));
export const pct = (value: string | null | undefined) => (value === null || value === undefined ? '—' : `${value}%`);
export const number = (value: string | number | null | undefined, digits = 0) =>
  value === null || value === undefined ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
export const amount = (value: string | null | undefined) =>
  value === null || value === undefined ? '—' : Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
export const day = (value: string | null | undefined) => value || '—';
/** `datetime-local` value (browser time) for a Date. */
export const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
