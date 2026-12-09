/** Client-side checks that mirror the serializers. The server remains the authority. */
export type FieldType = 'text' | 'email' | 'password' | 'textarea' | 'select' | 'int' | 'decimal' | 'date' | 'datetime' | 'checkbox' | 'multi';
export interface Field {
  name: string; label: string; type?: FieldType; required?: boolean; max?: number; places?: number; min?: number; maxValue?: number;
  options?: [string, string][]; hint?: string; initial?: string | boolean | string[]; nullable?: boolean; numeric?: boolean;
}
export type Values = Record<string, string | boolean | string[]>;

export function validateFields(fields: Field[], values: Values): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (field.type === 'checkbox' || field.type === 'multi') continue;
    const value = String(raw ?? '').trim();
    if (!value) { if (field.required) errors[field.name] = 'Required.'; continue; }
    if (field.max && value.length > field.max) errors[field.name] = `At most ${field.max} characters.`;
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) errors[field.name] = 'Enter a valid email address.';
    if (field.type === 'int' || field.type === 'decimal') {
      const places = field.type === 'int' ? 0 : field.places ?? 2;
      const pattern = places ? new RegExp(`^\\d+(\\.\\d{1,${places}})?$`) : /^\d+$/;
      if (!pattern.test(value)) errors[field.name] = places ? `Enter a number with at most ${places} decimal place${places > 1 ? 's' : ''}.` : 'Enter a whole number.';
      else if (field.min !== undefined && Number(value) < field.min) errors[field.name] = `Must be at least ${field.min}.`;
      else if (field.maxValue !== undefined && Number(value) > field.maxValue) errors[field.name] = `Must be at most ${field.maxValue}.`;
    }
    if (field.type === 'datetime' && Number.isNaN(Date.parse(value))) errors[field.name] = 'Enter a date and time.';
  }
  return errors;
}

/**
 * Builds a request body. Empty optional fields are omitted (the backend rejects blank strings and unknown fields);
 * nullable ids are sent as null only when clearing an existing value. Decimals stay strings.
 */
export function toBody(fields: Field[], values: Values, editing = false): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (field.type === 'checkbox') { body[field.name] = !!raw; continue; }
    if (field.type === 'multi') { const list = (raw as string[] | undefined) ?? []; if (list.length) body[field.name] = list.map(Number); continue; }
    const value = field.type === 'password' ? String(raw ?? '') : String(raw ?? '').trim();
    if (!value) { if (editing && field.nullable && field.initial) body[field.name] = null; continue; }
    if (field.type === 'int' || field.numeric) body[field.name] = Number(value);
    else if (field.type === 'datetime') body[field.name] = new Date(value).toISOString();
    else body[field.name] = value;
  }
  return body;
}

/** For PATCH: only what changed. */
export function changedOnly(fields: Field[], values: Values): Record<string, unknown> {
  const changed = fields.filter((f) => String(values[f.name] ?? '') !== String(f.initial ?? (f.type === 'checkbox' ? false : '')));
  return toBody(changed, values, true);
}
