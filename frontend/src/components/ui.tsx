import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

/** Amounts are integers in paise (assumption A4). */
export function formatMoney(minor: number): string {
  return inr.format(minor / 100);
}

export function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '–';
  const d = new Date(iso);
  return withTime
    ? d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : d.toLocaleDateString('en-IN', { dateStyle: 'medium' });
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.requestId && err.status >= 500 ? `${err.message} (ref ${err.requestId})` : err.message;
  return err instanceof Error ? err.message : 'Something went wrong';
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'danger-ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/20 hover:bg-indigo-500 focus-visible:outline-indigo-600',
  secondary: 'border border-slate-300 bg-white text-slate-700 shadow-xs hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-slate-400',
  danger: 'bg-rose-600 text-white shadow-sm shadow-rose-600/20 hover:bg-rose-500 focus-visible:outline-rose-600',
  ghost: 'text-indigo-700 hover:bg-indigo-50 focus-visible:outline-indigo-600',
  'danger-ghost': 'text-rose-600 hover:bg-rose-50 focus-visible:outline-rose-600',
};

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold whitespace-nowrap transition focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white shadow-sm shadow-slate-200/60">
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          {title && <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function PageTitle({ children, actions, description }: { children: ReactNode; actions?: ReactNode; description?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-bold tracking-tight text-slate-900">{children}</h1>
        {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type Tone = 'indigo' | 'emerald' | 'amber' | 'sky' | 'rose' | 'slate';
const TONES: Record<Tone, string> = {
  indigo: 'bg-indigo-50 text-indigo-600 ring-indigo-100',
  emerald: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
  amber: 'bg-amber-50 text-amber-600 ring-amber-100',
  sky: 'bg-sky-50 text-sky-600 ring-sky-100',
  rose: 'bg-rose-50 text-rose-600 ring-rose-100',
  slate: 'bg-slate-100 text-slate-500 ring-slate-200',
};

/** One headline number (a count from the API). Shows a placeholder while loading, a dash if unknown. */
export function StatCard({ label, value, icon, tone = 'indigo', hint, active, onClick }: {
  label: string;
  value: ReactNode;
  icon: ReactNode;
  tone?: Tone;
  hint?: ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 ${TONES[tone]}`}>{icon}</span>
      <span className="min-w-0">
        <span className="block truncate text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</span>
        <span className="mt-0.5 block text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
          {value === undefined ? <span className="inline-block h-6 w-10 animate-pulse rounded bg-slate-200 align-middle" /> : value}
        </span>
        {hint && <span className="block truncate text-xs text-slate-400">{hint}</span>}
      </span>
    </>
  );
  const base = `flex w-full items-center gap-4 rounded-2xl border bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition ${
    active ? 'border-indigo-300 ring-2 ring-indigo-100' : 'border-slate-200/80'
  }`;
  return onClick ? (
    <button type="button" aria-pressed={active} onClick={onClick} className={`${base} hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600`}>
      {body}
    </button>
  ) : (
    <div className={base}>{body}</div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{children}</div>;
}

/** Spinner with text, for whole-page or whole-card loading. */
export function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return (
    <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500" role="status">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-200 border-t-indigo-600" aria-hidden="true" />
      {children}
    </div>
  );
}

/** Label / value pairs (details of one record). */
export function InfoList({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="divide-y divide-slate-100 text-sm">
      {items.map(([k, v], i) => (
        <div key={i} className="grid grid-cols-[8rem_1fr] gap-3 py-2.5 first:pt-0 last:pb-0">
          <dt className="text-slate-500">{k}</dt>
          <dd className="min-w-0 font-medium break-words text-slate-800">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const openModals: object[] = [];

/** Centered dialog over the page. Escape or a click outside closes it. */
export function Modal({ title, onClose, children, size = 'md' }: { title: ReactNode; onClose: () => void; children: ReactNode; size?: 'md' | 'lg' }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Only the top-most open dialog reacts to Escape.
    const token = {};
    openModals.push(token);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && openModals[openModals.length - 1] === token) closeRef.current(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openModals.splice(openModals.indexOf(token), 1);
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className="anim-fade absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}
        className={`anim-pop relative max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-2xl ring-1 ring-slate-900/5 sm:rounded-2xl ${size === 'lg' ? 'sm:max-w-3xl' : 'sm:max-w-md'}`}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-100 bg-white/95 px-5 py-4 backdrop-blur">
          <h2 className="text-base font-semibold tracking-tight text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close dialog" className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confirm / prompt dialogs. Pages call `useDialog()`; outside a DialogProvider
// (e.g. in unit tests) it falls back to the browser's window.confirm / prompt.

interface ConfirmOptions { title: string; message?: string; confirmLabel?: string; danger?: boolean }
interface PromptOptions extends ConfirmOptions { inputLabel?: string; placeholder?: string; minLength?: number }
interface DialogApi {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  prompt: (o: PromptOptions) => Promise<string | null>;
}

const browserDialogs: DialogApi = {
  confirm: async (o) => window.confirm(o.message ? `${o.title}\n\n${o.message}` : o.title),
  prompt: async (o) => window.prompt(o.title),
};

const DialogContext = createContext<DialogApi | null>(null);

export function useDialog(): DialogApi {
  return useContext(DialogContext) ?? browserDialogs;
}

type Pending =
  | { kind: 'confirm'; o: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'prompt'; o: PromptOptions; resolve: (v: string | null) => void };

export function DialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState('');
  const apiRef = useRef<DialogApi>({
    confirm: (o) => new Promise((resolve) => { setText(''); setPending({ kind: 'confirm', o, resolve }); }),
    prompt: (o) => new Promise((resolve) => { setText(''); setPending({ kind: 'prompt', o, resolve }); }),
  });

  const close = (ok: boolean) => {
    if (pending?.kind === 'confirm') pending.resolve(ok);
    if (pending?.kind === 'prompt') pending.resolve(ok ? text : null);
    setPending(null);
  };

  const o = pending?.o;
  const tooShort = pending?.kind === 'prompt' && text.trim().length < (pending.o.minLength ?? 0);

  return (
    <DialogContext.Provider value={apiRef.current}>
      {children}
      {pending && o && (
        <Modal title={o.title} onClose={() => close(false)}>
          <form onSubmit={(e) => { e.preventDefault(); if (!tooShort) close(true); }} className="space-y-4">
            <div className="flex gap-3">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${o.danger ? 'bg-rose-50 text-rose-600' : 'bg-indigo-50 text-indigo-600'}`} aria-hidden="true">
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                  {o.danger ? <path d="M12 3 2 20h20L12 3ZM12 10v4M12 17h.01" /> : <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 8h.01" />}
                </svg>
              </span>
              <p className="pt-2 text-sm text-slate-600">{o.message ?? (pending.kind === 'confirm' ? 'Please confirm to continue.' : 'Add a short note below.')}</p>
            </div>
            {pending.kind === 'prompt' && (
              <Field label={pending.o.inputLabel ?? 'Note'}>
                <textarea autoFocus className="input" rows={3} placeholder={pending.o.placeholder} value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
            )}
            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" onClick={() => close(false)}>Go back</Button>
              <Button type="submit" autoFocus={pending.kind === 'confirm'} variant={o.danger ? 'danger' : 'primary'} disabled={tooShort}>{o.confirmLabel ?? 'Confirm'}</Button>
            </div>
          </form>
        </Modal>
      )}
    </DialogContext.Provider>
  );
}

/** Live totals for headline cards: one `pageSize: 1` request per filter, reading `meta.total`. */
export function useTotals(path: string, filters: Record<string, Record<string, string | number | boolean | undefined>>, deps: unknown[]) {
  return useLoad(async () => {
    const pairs = await Promise.all(
      Object.entries(filters).map(async ([key, query]) => [key, (await api.page<unknown>(path, { ...query, page: 1, pageSize: 1 })).meta.total] as const),
    );
    return Object.fromEntries(pairs) as Record<string, number>;
  }, deps);
}

const GREEN = 'bg-emerald-50 text-emerald-700 ring-emerald-600/20';
const AMBER = 'bg-amber-50 text-amber-800 ring-amber-600/25';
const SKY = 'bg-sky-50 text-sky-700 ring-sky-600/20';
const INDIGO = 'bg-indigo-50 text-indigo-700 ring-indigo-600/20';
const GREY = 'bg-slate-100 text-slate-600 ring-slate-500/20';
const RED = 'bg-rose-50 text-rose-700 ring-rose-600/20';

const STATUS_COLORS: Record<string, string> = {
  ACTIVE: GREEN, PAID: GREEN, SUCCEEDED: GREEN, COMPLETED: GREEN, APPROVED: GREEN, APPLIED: GREEN,
  PENDING: AMBER, OPEN: AMBER, ASSIGNED: SKY, IN_PROGRESS: INDIGO, DEFERRED: GREY,
  CANCELLED: GREY, VOID: GREY, EXPIRED: GREY, INACTIVE: GREY,
  FAILED: RED, REJECTED: RED, AMOUNT_MISMATCH: RED, CONFLICT: RED,
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset ${STATUS_COLORS[status] ?? GREY}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />
      {status.replace(/_/g, ' ')}
    </span>
  );
}

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'success' | 'info' | 'warning'; children: ReactNode }) {
  const styles = {
    error: 'border-rose-200 bg-rose-50 text-rose-800 before:bg-rose-500',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800 before:bg-emerald-500',
    info: 'border-sky-200 bg-sky-50 text-sky-800 before:bg-sky-500',
    warning: 'border-amber-200 bg-amber-50 text-amber-900 before:bg-amber-500',
  }[kind];
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`relative overflow-hidden rounded-lg border py-2.5 pr-3 pl-4 text-sm before:absolute before:inset-y-0 before:left-0 before:w-1 ${styles}`}
    >
      {children}
    </div>
  );
}

export function Field({ label, error, children }: { label: string; error?: string | undefined; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {error && <span className="mt-1.5 block text-xs font-medium text-rose-600">{error}</span>}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-10 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-400 shadow-xs ring-1 ring-slate-200" aria-hidden="true">
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l9-4 9 4-9 4-9-4Z" /><path d="M3 12l9 4 9-4M3 17l9 4 9-4" /></svg>
      </span>
      <p className="text-sm text-slate-500">{children}</p>
    </div>
  );
}

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
}

export function Table<T extends { id: string }>({ rows, columns, empty = 'Nothing here yet.', loading = false }: { rows: T[]; columns: Column<T>[]; empty?: string; loading?: boolean }) {
  if (rows.length === 0 && loading) return <TableSkeleton columns={columns.length} />;
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-y border-slate-100 bg-slate-50/80">
            {columns.map((c) => (
              <th key={c.header} className="px-5 py-2.5 text-left text-xs font-semibold tracking-wide whitespace-nowrap text-slate-500 uppercase">{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.id} className="align-top transition-colors hover:bg-slate-50/70">
              {columns.map((c) => (
                <td key={c.header} className={`px-5 py-3 text-slate-700 ${c.className ?? ''}`}>{c.cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TableSkeleton({ columns }: { columns: number }) {
  return (
    <div className="space-y-3 py-2" role="status" aria-label="Loading">
      {Array.from({ length: 5 }, (_, r) => (
        <div key={r} className="flex gap-4">
          {Array.from({ length: Math.max(columns, 2) }, (_, c) => (
            <span key={c} className="h-4 flex-1 animate-pulse rounded bg-slate-100" style={{ animationDelay: `${(r + c) * 60}ms` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-4 text-sm">
      <span className="text-slate-500">Page <span className="font-semibold text-slate-700">{page}</span> of <span className="font-semibold text-slate-700">{pages}</span></span>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}

/** Loads data on mount and whenever `deps` change; `reload()` refetches. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(loader, deps);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await load());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, loading, reload };
}

/** Runs an action, tracking busy state and its error (for buttons and forms). */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Form values plus the server's validation messages. After a successful submit the form is reset. */
export function useForm<T extends Record<string, string>>(initial: T) {
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const submit = async (send: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    setFieldErrors({});
    try {
      await send();
      setForm(initial);
      return true;
    } catch (err) {
      if (err instanceof ApiError) setFieldErrors(err.fieldErrors);
      setError(errorMessage(err));
      return false;
    }
  };
  const bind = (key: keyof T) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });
  return { form, error, fieldErrors, submit, bind };
}

/** For PATCH requests: only the fields the user changed. A cleared field is sent as null. */
export function changedFields(before: Record<string, string>, after: Record<string, string>): Record<string, string | null> {
  const changes: Record<string, string | null> = {};
  for (const [key, raw] of Object.entries(after)) {
    const value = raw.trim();
    if (value !== (before[key] ?? '').trim()) changes[key] = value === '' ? null : value;
  }
  return changes;
}
