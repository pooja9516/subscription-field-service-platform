import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../../api/client';
import type { Address, Customer, Plan, Subscription } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Empty, Field, Loading, PageTitle, changedFields, formatMoney, useAction, useDialog, useForm, useLoad } from '../../components/ui';

function useMyCustomerId(): string | null {
  return useAuth().profile?.customer?.id ?? null;
}

export function MyDetailsPage() {
  const customerId = useMyCustomerId();
  const customer = useLoad(() => (customerId ? api.get<Customer>(`/customers/${customerId}`) : Promise.resolve(null)), [customerId]);
  if (!customerId) return <Alert>Your account has no customer record.</Alert>;
  return (
    <>
      <PageTitle description="Your contact details and the addresses where we install.">My details</PageTitle>
      <div className="space-y-4">
        {customer.error && <Alert>{customer.error}</Alert>}
        {customer.loading && !customer.data && <Loading />}
        {customer.data && <ContactDetails customer={customer.data} onSaved={customer.reload} />}
        <AddressManager customerId={customerId} />
      </div>
    </>
  );
}

export function BuyPlanPage() {
  const customerId = useMyCustomerId();
  if (!customerId) return <Alert>Your account has no customer record.</Alert>;
  return (
    <>
      <PageTitle description="Pick a plan, choose where to install it, and you're done.">Buy a plan</PageTitle>
      <BuyPlan customerId={customerId} />
    </>
  );
}

/** Contact details of the customer record. This is separate from the login account (email used to sign in). */
export function ContactDetails({ customer, onSaved }: { customer: Customer; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <ContactForm
        customer={customer}
        onCancel={() => setEditing(false)}
        onDone={async () => { setEditing(false); await onSaved(); }}
      />
    );
  }
  return (
    <Card title="Contact details" actions={<Button variant="secondary" onClick={() => setEditing(true)}>{icons.note({ className: 'h-4 w-4' })}Edit</Button>}>
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        {([['Name', customer.fullName, icons.user], ['Email', customer.email ?? '–', icons.mail], ['Phone', customer.phone ?? '–', icons.phone]] as const).map(([k, v, icon]) => (
          <div key={k} className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-500 shadow-xs ring-1 ring-slate-200">{icon({ className: 'h-4 w-4' })}</span>
            <span className="min-w-0"><dt className="text-xs text-slate-500">{k}</dt><dd className="truncate font-medium text-slate-900">{v}</dd></span>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function ContactForm({ customer, onDone, onCancel }: { customer: Customer; onDone: () => Promise<void>; onCancel: () => void }) {
  const original = { fullName: customer.fullName, email: customer.email ?? '', phone: customer.phone ?? '' };
  const f = useForm(original);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const changes = changedFields(original, f.form);
    if (Object.keys(changes).length === 0) return onCancel();
    if (await f.submit(() => api.patch(`/customers/${customer.id}`, changes))) await onDone();
  };

  return (
    <Card title="Edit contact details">
      <form onSubmit={save} className="space-y-3">
        {f.error && <Alert>{f.error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Full name" error={f.fieldErrors.fullName}><input className="input" required {...f.bind('fullName')} /></Field>
          <Field label="Email (optional)" error={f.fieldErrors.email}><input className="input" type="email" {...f.bind('email')} /></Field>
          <Field label="Phone (optional)" error={f.fieldErrors.phone}><input className="input" {...f.bind('phone')} /></Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit">Save</Button>
          <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

const emptyAddress = { label: '', line1: '', line2: '', city: '', state: '', postalCode: '', country: 'IN' };

const toForm = (a: Address): typeof emptyAddress => ({
  label: a.label ?? '', line1: a.line1, line2: a.line2 ?? '', city: a.city, state: a.state, postalCode: a.postalCode, country: a.country,
});

export function AddressManager({ customerId }: { customerId: string }) {
  const list = useLoad(() => api.page<Address>(`/customers/${customerId}/addresses`, { pageSize: 100 }), [customerId]);
  const [editing, setEditing] = useState<Address | null>(null);
  const { busy, error, run } = useAction();
  const dialog = useDialog();

  const archive = async (id: string) => {
    if (!(await dialog.confirm({ title: 'Remove this address?', message: 'Existing subscriptions keep it.', confirmLabel: 'Remove', danger: true }))) return;
    const ok = await run(() => api.delete(`/customers/${customerId}/addresses/${id}`));
    if (ok !== undefined) {
      if (editing?.id === id) setEditing(null);
      await list.reload();
    }
  };

  return (
    <div className="grid items-start gap-4 md:grid-cols-2">
      <Card title="Saved addresses">
        {list.error && <Alert>{list.error}</Alert>}
        {error && <Alert>{error}</Alert>}
        {list.data && list.data.data.length === 0 && <Empty>No addresses yet.</Empty>}
        <ul className="space-y-2">
          {list.data?.data.map((a) => (
            <li key={a.id} className={`flex items-start justify-between gap-3 rounded-xl border p-3 text-sm transition ${editing?.id === a.id ? 'border-indigo-300 bg-indigo-50/50 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-slate-300'}`}>
              <span className="flex min-w-0 gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">{icons.details({ className: 'h-4 w-4' })}</span>
                <span className="min-w-0 text-slate-600">
                  {a.label && <strong className="block text-slate-900">{a.label}</strong>}
                  {a.line1}{a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.postalCode}, {a.country}
                </span>
              </span>
              <span className="flex shrink-0 gap-1">
                <Button variant="ghost" disabled={busy} onClick={() => setEditing(a)}>Edit</Button>
                <Button variant="danger-ghost" disabled={busy} onClick={() => void archive(a.id)}>Remove</Button>
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={<span className="flex items-center gap-2">{editing ? icons.note({ className: 'h-4 w-4 text-indigo-500' }) : icons.plus({ className: 'h-4 w-4 text-indigo-500' })}{editing ? 'Edit address' : 'Add an address'}</span>}>
        <AddressForm
          key={editing?.id ?? 'new'}
          customerId={customerId}
          address={editing}
          onCancel={() => setEditing(null)}
          onDone={async () => { setEditing(null); await list.reload(); }}
        />
      </Card>
    </div>
  );
}

function AddressForm({ customerId, address, onDone, onCancel }: {
  customerId: string;
  address: Address | null;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const original = address ? toForm(address) : emptyAddress;
  const f = useForm(original);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (address) {
      const changes = changedFields(original, f.form);
      if (Object.keys(changes).length === 0) return onCancel();
      if (await f.submit(() => api.patch(`/customers/${customerId}/addresses/${address.id}`, changes))) await onDone();
    } else {
      // Optional fields are left out instead of sent empty.
      const body = Object.fromEntries(Object.entries(f.form).filter(([, v]) => v.trim() !== ''));
      if (await f.submit(() => api.post(`/customers/${customerId}/addresses`, body))) await onDone();
    }
  };

  return (
    <form onSubmit={save} className="space-y-3">
      {address && <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500">If a subscription already uses this address, only the label can change. Add a new address for a new location.</p>}
      {f.error && <Alert>{f.error}</Alert>}
      <Field label="Label (optional, e.g. Home)" error={f.fieldErrors.label}><input className="input" {...f.bind('label')} /></Field>
      <Field label="Address line 1" error={f.fieldErrors.line1}><input className="input" required {...f.bind('line1')} /></Field>
      <Field label="Address line 2 (optional)" error={f.fieldErrors.line2}><input className="input" {...f.bind('line2')} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="City" error={f.fieldErrors.city}><input className="input" required {...f.bind('city')} /></Field>
        <Field label="State" error={f.fieldErrors.state}><input className="input" required {...f.bind('state')} /></Field>
        <Field label="Postal code" error={f.fieldErrors.postalCode}><input className="input" required {...f.bind('postalCode')} /></Field>
        <Field label="Country" error={f.fieldErrors.country}><input className="input" required maxLength={2} {...f.bind('country')} /></Field>
      </div>
      <div className="flex gap-2">
        <Button type="submit">{address ? 'Save changes' : 'Save address'}</Button>
        {address && <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}
export function BuyPlan({ customerId, asOffice = false }: { customerId: string; asOffice?: boolean }) {
  const navigate = useNavigate();
  const plans = useLoad(() => api.page<Plan>('/plans', { isActive: true, pageSize: 100 }), []);
  const addresses = useLoad(() => api.page<Address>(`/customers/${customerId}/addresses`, { pageSize: 100 }), [customerId]);
  const [planId, setPlanId] = useState('');
  const [addressId, setAddressId] = useState('');
  const [preferredInstallDate, setDate] = useState('');
  const { busy, error, run } = useAction();

  const byService = useMemo(() => {
    const groups = new Map<string, Plan[]>();
    for (const p of plans.data?.data ?? []) {
      if (!p.service.isActive) continue;
      groups.set(p.service.name, [...(groups.get(p.service.name) ?? []), p]);
    }
    return [...groups.entries()];
  }, [plans.data]);

  const selected = plans.data?.data.find((p) => p.id === planId);

  const buy = async () => {
    const sub = await run(() =>
      api.post<Subscription>('/subscriptions', {
        ...(asOffice ? { customerId } : {}),
        planId,
        addressId,
        ...(preferredInstallDate ? { preferredInstallDate } : {}),
      }),
    );
    if (sub) navigate(`/subscriptions/${sub.id}`);
  };

  return (
    <div className="space-y-4">
      {plans.error && <Alert>{plans.error}</Alert>}
      {plans.loading && !plans.data && <Loading>Loading plans…</Loading>}
      {byService.length === 0 && plans.data && <Empty>No plans are on sale right now.</Empty>}
      {byService.map(([service, list]) => (
        <Card key={service} title={service}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPlanId(p.id)}
                aria-pressed={planId === p.id}
                className={`group relative rounded-xl border p-4 text-left transition ${planId === p.id ? 'border-indigo-500 bg-indigo-50/40 ring-2 ring-indigo-200' : 'border-slate-200 hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md'}`}
              >
                <span className={`absolute top-3 right-3 flex h-5 w-5 items-center justify-center rounded-full border transition ${planId === p.id ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-transparent'}`}>
                  {icons.check({ className: 'h-3 w-3' })}
                </span>
                <span className="block pr-6 font-semibold text-slate-900">{p.name}</span>
                <span className="mt-2 block text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{formatMoney(p.priceMinor)}</span>
                <span className="mt-0.5 block text-xs text-slate-500">for {p.durationMonths} months</span>
              </button>
            ))}
          </div>
        </Card>
      ))}

      <Card title="Where and when">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Installation address">
            <select className="input" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
              <option value="">Choose an address…</option>
              {addresses.data?.data.map((a) => <option key={a.id} value={a.id}>{a.label ? `${a.label}: ` : ''}{a.line1}, {a.city}</option>)}
            </select>
          </Field>
          <Field label="Preferred installation date (optional)">
            <input className="input" type="date" value={preferredInstallDate} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        {addresses.data?.data.length === 0 && <div className="mt-3"><Alert kind="warning">Add an address first.</Alert></div>}
        {selected && (
          <details className="mt-3 text-sm"><summary className="cursor-pointer text-indigo-600">Plan terms</summary><p className="mt-2 rounded-lg bg-slate-50 p-3 whitespace-pre-wrap text-slate-600">{selected.terms}</p></details>
        )}
        <div className="mt-5 space-y-3 border-t border-slate-100 pt-4">
          {error && <Alert>{error}</Alert>}
          <Button className="h-11 px-5" disabled={busy || !planId || !addressId} onClick={() => void buy()}>
            {selected ? `Buy for ${formatMoney(selected.priceMinor)}` : 'Buy'}
          </Button>
          <p className="text-xs text-slate-500">The subscription starts after payment and installation are both done.</p>
        </div>
      </Card>
    </div>
  );
}
