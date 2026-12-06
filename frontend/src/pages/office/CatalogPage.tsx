import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Branch, Plan, Service } from '../../api/types';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Field, PageTitle, StatusBadge, Table, formatMoney, useAction, useDialog, useForm, useLoad } from '../../components/ui';

/**
 * Super Admin: branches, services and plans. Price changes never affect existing
 * subscriptions: each subscription keeps a snapshot of the plan it bought.
 */
export function CatalogPage() {
  const branches = useLoad(() => api.page<Branch>('/branches', { pageSize: 100 }), []);
  const services = useLoad(() => api.page<Service>('/services', { pageSize: 100 }), []);
  const plans = useLoad(() => api.page<Plan>('/plans', { pageSize: 100 }), []);
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState<Plan | null>(null);
  const dialog = useDialog();

  const toggle = async (path: string, isActive: boolean, name?: string) => {
    if (isActive && name && !(await dialog.confirm({ title: `Take ${name} out of use?`, message: 'It stays in history and can be switched back on at any time.', confirmLabel: 'Confirm', danger: true }))) return;
    const ok = await run(() => api.patch(path, { isActive: !isActive }));
    if (ok !== undefined) { await branches.reload(); await services.reload(); await plans.reload(); }
  };

  return (
    <>
      <PageTitle description="Branches, the services you sell, and the plans customers can buy.">Branches &amp; catalogue</PageTitle>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2">{icons.staff({ className: 'h-4 w-4 text-indigo-500' })}Branches</span>}>
          <Table
            loading={branches.loading}
            rows={branches.data?.data ?? []}
            empty="No branches yet. Create the first one to add staff and customers."
            columns={[
              { header: 'Code', cell: (b) => <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">{b.code}</code> },
              { header: 'Name', cell: (b) => <span className="font-medium text-slate-900">{b.name}</span> },
              { header: 'Status', cell: (b) => <StatusBadge status={b.isActive === false ? 'INACTIVE' : 'ACTIVE'} /> },
              { header: '', cell: (b) => <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/branches/${b.id}`, b.isActive !== false, `branch ${b.name}`)}>{b.isActive === false ? 'Re-open' : 'Close'}</Button> },
            ]}
          />
          <NewBranch onDone={branches.reload} />
        </Card>
        <Card title={<span className="flex items-center gap-2">{icons.catalog({ className: 'h-4 w-4 text-indigo-500' })}Services</span>}>
          <Table
            loading={services.loading}
            rows={services.data?.data ?? []}
            columns={[
              { header: 'Code', cell: (s) => <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">{s.code}</code> },
              { header: 'Name', cell: (s) => <span className="font-medium text-slate-900">{s.name}</span> },
              { header: 'Status', cell: (s) => <StatusBadge status={s.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
              { header: '', cell: (s) => <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/services/${s.id}`, s.isActive, `service ${s.name}`)}>{s.isActive ? 'Retire' : 'Re-enable'}</Button> },
            ]}
          />
          <NewService onDone={services.reload} />
        </Card>
        <div className="lg:col-span-2">
        <Card title={<span className="flex items-center gap-2">{icons.subscriptions({ className: 'h-4 w-4 text-indigo-500' })}Plans</span>}>
          <Table
            loading={plans.loading}
            rows={plans.data?.data ?? []}
            columns={[
              { header: 'Plan', cell: (p) => <span><span className="font-medium text-slate-900">{p.name}</span><br /><span className="text-xs text-slate-500">{p.service.name}</span></span> },
              { header: 'Price', cell: (p) => <span className="whitespace-nowrap"><span className="font-semibold text-slate-900 tabular-nums">{formatMoney(p.priceMinor)}</span> <span className="text-xs text-slate-500">/ {p.durationMonths} mo</span></span> },
              { header: 'Status', cell: (p) => <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
              {
                header: '',
                cell: (p) => (
                  <span className="flex gap-1">
                    <Button variant="ghost" disabled={busy} onClick={() => setEditing(p)}>Edit</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/plans/${p.id}`, p.isActive, `plan ${p.name}`)}>{p.isActive ? 'Retire' : 'Re-enable'}</Button>
                  </span>
                ),
              },
            ]}
          />
          {editing ? (
            <EditPlan
              key={editing.id}
              plan={editing}
              onCancel={() => setEditing(null)}
              onDone={async () => { setEditing(null); await plans.reload(); }}
            />
          ) : (
            <NewPlan services={services.data?.data ?? []} onDone={plans.reload} />
          )}
        </Card>
        </div>
      </div>
    </>
  );
}

// Rupees typed in the form, paise sent to the API (integer, no float drift).
const toPaise = (rupees: string) => Math.round(Number(rupees) * 100);

function NewBranch({ onDone }: { onDone: () => Promise<void> }) {
  const f = useForm({ code: '', name: '' });
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (await f.submit(() => api.post('/branches', f.form))) await onDone();
  };
  return (
    <form onSubmit={create} className="mt-5 space-y-3 border-t border-slate-100 pt-5">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">{icons.plus({ className: 'h-4 w-4 text-indigo-500' })}New branch</h3>
      {f.error && <Alert>{f.error}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code" error={f.fieldErrors.code}><input className="input" required {...f.bind('code')} /></Field>
        <Field label="Name" error={f.fieldErrors.name}><input className="input" required {...f.bind('name')} /></Field>
      </div>
      <Button type="submit">Add branch</Button>
    </form>
  );
}

function NewService({ onDone }: { onDone: () => Promise<void> }) {
  const f = useForm({ code: '', name: '', description: '' });
  const create = async (e: FormEvent) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(f.form).filter(([, v]) => v.trim() !== ''));
    if (await f.submit(() => api.post('/services', body))) await onDone();
  };
  return (
    <form onSubmit={create} className="mt-5 space-y-3 border-t border-slate-100 pt-5">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">{icons.plus({ className: 'h-4 w-4 text-indigo-500' })}New service</h3>
      {f.error && <Alert>{f.error}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code" error={f.fieldErrors.code}><input className="input" required {...f.bind('code')} /></Field>
        <Field label="Name" error={f.fieldErrors.name}><input className="input" required {...f.bind('name')} /></Field>
      </div>
      <Field label="Description (optional)" error={f.fieldErrors.description}><input className="input" {...f.bind('description')} /></Field>
      <Button type="submit">Add service</Button>
    </form>
  );
}

function NewPlan({ services, onDone }: { services: Service[]; onDone: () => Promise<void> }) {
  const f = useForm({ serviceId: '', code: '', name: '', priceRupees: '', durationMonths: '12', terms: '' });
  const create = async (e: FormEvent) => {
    e.preventDefault();
    const { priceRupees, durationMonths, ...rest } = f.form;
    if (await f.submit(() => api.post('/plans', { ...rest, priceMinor: toPaise(priceRupees), durationMonths: Number(durationMonths) }))) await onDone();
  };
  return (
    <form onSubmit={create} className="mt-5 space-y-3 border-t border-slate-100 pt-5">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">{icons.plus({ className: 'h-4 w-4 text-indigo-500' })}New plan</h3>
      {f.error && <Alert>{f.error}</Alert>}
      <Field label="Service" error={f.fieldErrors.serviceId}>
        <select className="input" required {...f.bind('serviceId')}>
          <option value="">Choose…</option>
          {services.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code" error={f.fieldErrors.code}><input className="input" required {...f.bind('code')} /></Field>
        <Field label="Name" error={f.fieldErrors.name}><input className="input" required {...f.bind('name')} /></Field>
        <Field label="Price (₹)" error={f.fieldErrors.priceMinor}><input className="input" type="number" min="0" step="0.01" required {...f.bind('priceRupees')} /></Field>
        <Field label="Duration (months)" error={f.fieldErrors.durationMonths}><input className="input" type="number" min="1" max="60" required {...f.bind('durationMonths')} /></Field>
      </div>
      <Field label="Terms (10+ characters)" error={f.fieldErrors.terms}><textarea className="input" rows={3} required {...f.bind('terms')} /></Field>
      <Button type="submit">Add plan</Button>
    </form>
  );
}

function EditPlan({ plan, onDone, onCancel }: { plan: Plan; onDone: () => Promise<void>; onCancel: () => void }) {
  const f = useForm({ name: plan.name, priceRupees: String(plan.priceMinor / 100), durationMonths: String(plan.durationMonths), terms: plan.terms });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const changes: Record<string, string | number> = {};
    if (f.form.name.trim() !== plan.name) changes.name = f.form.name.trim();
    if (toPaise(f.form.priceRupees) !== plan.priceMinor) changes.priceMinor = toPaise(f.form.priceRupees);
    if (Number(f.form.durationMonths) !== plan.durationMonths) changes.durationMonths = Number(f.form.durationMonths);
    if (f.form.terms.trim() !== plan.terms) changes.terms = f.form.terms.trim();
    if (Object.keys(changes).length === 0) return onCancel();
    if (await f.submit(() => api.patch(`/plans/${plan.id}`, changes))) await onDone();
  };
  return (
    <form onSubmit={save} className="mt-5 space-y-3 border-t border-slate-100 pt-5">
      <h3 className="text-sm font-semibold text-slate-900">Edit plan: {plan.service.name}, {plan.name}</h3>
      <Alert kind="info">New purchases use the new values. Existing subscriptions keep the price and terms they were bought with.</Alert>
      {f.error && <Alert>{f.error}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" error={f.fieldErrors.name}><input className="input" required {...f.bind('name')} /></Field>
        <Field label="Price (₹)" error={f.fieldErrors.priceMinor}><input className="input" type="number" min="0" step="0.01" required {...f.bind('priceRupees')} /></Field>
        <Field label="Duration (months)" error={f.fieldErrors.durationMonths}><input className="input" type="number" min="1" max="60" required {...f.bind('durationMonths')} /></Field>
      </div>
      <Field label="Terms (10+ characters)" error={f.fieldErrors.terms}><textarea className="input" rows={3} required {...f.bind('terms')} /></Field>
      <div className="flex gap-2">
        <Button type="submit">Save changes</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}