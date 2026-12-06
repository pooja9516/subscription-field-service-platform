import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Branch, Plan, Service } from '../../api/types';
import { Alert, Button, Card, Field, PageTitle, StatusBadge, Table, formatMoney, useAction, useForm, useLoad } from '../../components/ui';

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

  const toggle = async (path: string, isActive: boolean) => {
    const ok = await run(() => api.patch(path, { isActive: !isActive }));
    if (ok !== undefined) { await branches.reload(); await services.reload(); await plans.reload(); }
  };

  return (
    <>
      <PageTitle>Branches &amp; catalogue</PageTitle>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Branches">
          <Table
            rows={branches.data?.data ?? []}
            empty="No branches yet. Create the first one to add staff and customers."
            columns={[
              { header: 'Code', cell: (b) => <code className="text-xs">{b.code}</code> },
              { header: 'Name', cell: (b) => b.name },
              { header: 'Status', cell: (b) => <StatusBadge status={b.isActive === false ? 'INACTIVE' : 'ACTIVE'} /> },
              { header: '', cell: (b) => <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/branches/${b.id}`, b.isActive !== false)}>{b.isActive === false ? 'Re-open' : 'Close'}</Button> },
            ]}
          />
          <NewBranch onDone={branches.reload} />
        </Card>
        <Card title="Services">
          <Table
            rows={services.data?.data ?? []}
            columns={[
              { header: 'Code', cell: (s) => <code className="text-xs">{s.code}</code> },
              { header: 'Name', cell: (s) => s.name },
              { header: 'Status', cell: (s) => <StatusBadge status={s.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
              { header: '', cell: (s) => <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/services/${s.id}`, s.isActive)}>{s.isActive ? 'Retire' : 'Re-enable'}</Button> },
            ]}
          />
          <NewService onDone={services.reload} />
        </Card>
        <Card title="Plans">
          <Table
            rows={plans.data?.data ?? []}
            columns={[
              { header: 'Plan', cell: (p) => <span>{p.name}<br /><span className="text-xs text-slate-500">{p.service.name}</span></span> },
              { header: 'Price', cell: (p) => `${formatMoney(p.priceMinor)} / ${p.durationMonths} mo` },
              { header: 'Status', cell: (p) => <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
              {
                header: '',
                cell: (p) => (
                  <span className="flex gap-1">
                    <Button variant="ghost" disabled={busy} onClick={() => setEditing(p)}>Edit</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => void toggle(`/plans/${p.id}`, p.isActive)}>{p.isActive ? 'Retire' : 'Re-enable'}</Button>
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
    <form onSubmit={create} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">New branch</h3>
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
    <form onSubmit={create} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">New service</h3>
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
    <form onSubmit={create} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">New plan</h3>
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
    <form onSubmit={save} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">Edit plan: {plan.service.name}, {plan.name}</h3>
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