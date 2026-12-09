import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api/transport';
import { changedOnly, toBody, validateFields, type Field, type Values } from '../validation';
import { ErrorBox } from './ui';

const initialValues = (fields: Field[]): Values => Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === 'checkbox' ? false : f.type === 'multi' ? [] : '')]));

export function Form({ fields, submitLabel, onSubmit, patch, check, onCancel, children }: {
  fields: Field[]; submitLabel: string; onSubmit: (body: Record<string, unknown>) => Promise<unknown>; patch?: boolean;
  check?: (values: Values) => Record<string, string>; onCancel?: () => void; children?: ReactNode;
}) {
  const [values, setValues] = useState<Values>(() => initialValues(fields));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (busy) return;
    const found = { ...validateFields(fields, values), ...(check?.(values) ?? {}) };
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length) return;
    const body = patch ? changedOnly(fields, values) : toBody(fields, values);
    if (patch && !Object.keys(body).length) { setFailure(new Error('Nothing has changed.')); return; }
    setBusy(true);
    try {
      await onSubmit(body);
      if (alive.current && !patch) setValues(initialValues(fields));
    } catch (error) {
      if (!alive.current) return;
      setFailure(error as Error);
      if (error instanceof ApiError) {
        const server: Record<string, string> = {};
        for (const [k, v] of Object.entries(error.details)) if (fields.some((f) => f.name === k) && Array.isArray(v)) server[k] = v.join(' ');
        setErrors(server);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <form className="form" noValidate onSubmit={submit}>
      <div className="grid">
        {fields.map((f) => {
          const value = values[f.name];
          const set = (v: string | boolean | string[]) => setValues((old: Values) => ({ ...old, [f.name]: v }));
          const common = { name: f.name, 'aria-invalid': !!errors[f.name], onChange: (e: any) => set(e.target.value) };
          if (f.type === 'checkbox') return <label key={f.name} className="check"><input type="checkbox" name={f.name} checked={!!value} onChange={(e: any) => set(e.target.checked)} /> {f.label}</label>;
          if (f.type === 'multi') return (
            <fieldset key={f.name} className="wide"><legend>{f.label}</legend>
              {!f.options?.length && <span className="hint">None available.</span>}
              {f.options?.map(([v, t]) => <label key={v} className="check"><input type="checkbox" checked={(value as string[]).includes(v)} onChange={(e: any) => set(e.target.checked ? [...(value as string[]), v] : (value as string[]).filter((x) => x !== v))} /> {t}</label>)}
            </fieldset>
          );
          return (
            <label key={f.name} className={f.type === 'textarea' ? 'wide' : ''}>
              <span>{f.label}{f.required ? <em aria-hidden="true"> *</em> : null}</span>
              {f.type === 'select' ? (
                <select {...common} value={(value as string) ?? ''}><option value="">{f.required ? 'Choose…' : 'None'}</option>{f.options?.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
              ) : f.type === 'textarea' ? (
                <textarea {...common} rows={3} maxLength={f.max} value={(value as string) ?? ''} />
              ) : (
                <input {...common} value={(value as string) ?? ''} maxLength={f.max}
                  type={f.type === 'datetime' ? 'datetime-local' : f.type === 'int' || f.type === 'decimal' ? 'text' : f.type ?? 'text'}
                  inputMode={f.type === 'int' ? 'numeric' : f.type === 'decimal' ? 'decimal' : undefined}
                  autoComplete={f.type === 'password' ? 'new-password' : 'off'} />
              )}
              {errors[f.name] ? <span className="field-error">{errors[f.name]}</span> : f.hint ? <span className="hint">{f.hint}</span> : null}
            </label>
          );
        })}
      </div>
      {children}
      {failure && <ErrorBox error={failure} />}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

/** A button that opens a form in a dialog, then refreshes its caller. */
export function FormButton({ text, title, primary, ...form }: { text: string; title?: string; primary?: boolean } & Parameters<typeof Form>[0]) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={primary ? 'primary' : ''} onClick={() => setOpen(true)}>{text}</button>
      {open && (
        <Dialog title={title ?? text} close={() => setOpen(false)}>
          <Form {...form} onCancel={() => setOpen(false)} onSubmit={async (body) => { await form.onSubmit(body); setOpen(false); }} />
        </Dialog>
      )}
    </>
  );
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<any>(null);
  useEffect(() => { const node = ref.current; if (node && !node.open) node.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e: any) => { e.preventDefault(); close(); }}>
      <header><h2>{title}</h2><button type="button" aria-label="Close" onClick={close}>✕</button></header>
      {children}
    </dialog>
  );
}

/** One-click server action with its own pending and error state. */
export function ActionButton({ text, run, confirm, primary, danger }: { text: string; run: () => Promise<unknown>; confirm?: string; primary?: boolean; danger?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
  const [asking, setAsking] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function go() {
    setAsking(false); setBusy(true); setFailure(null);
    try { await run(); } catch (e) { if (alive.current) setFailure(e as Error); }
    if (alive.current) setBusy(false);
  }
  return (
    <>
      <button type="button" className={primary ? 'primary' : danger ? 'danger' : ''} disabled={busy} onClick={() => (confirm ? setAsking(true) : void go())}>{busy ? 'Working…' : text}</button>
      {asking && <Dialog title={text} close={() => setAsking(false)}><p>{confirm}</p><div className="row"><button type="button" className="primary" onClick={() => void go()}>Confirm</button><button type="button" onClick={() => setAsking(false)}>Back</button></div></Dialog>}
      {failure && <Dialog title={`${text} was refused`} close={() => setFailure(null)}><ErrorBox error={failure} /></Dialog>}
    </>
  );
}
