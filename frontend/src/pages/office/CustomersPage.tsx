import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { Branch, Customer, Subscription } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Alert, Button, Card, Field, PageTitle, Pager, StatusBadge, Table, formatMoney, useLoad } from '../../components/ui';
import { AddressManager, BuyPlan, ContactDetails } from '../customer/CustomerPages';

const PAGE_SIZE = 20;

export function CustomersPage() {
  const { hasRole } = useAuth();
  const isSuper = hasRole('SUPER_ADMIN');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const list = useLoad(() => api.page<Customer>('/customers', { search: query, page, pageSize: PAGE_SIZE }), [query, page]);
  const branches = useLoad(() => (isSuper ? api.page<Branch>('/branches', { pageSize: 100 }).then((r) => r.data) : Promise.resolve([] as Branch[])), [isSuper]);

  const [form, setForm] = useState({ fullName: '', email: '', phone: '', branchId: '' });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim() !== ''));
    try {
      await api.post('/customers', body);
      setForm({ fullName: '', email: '', phone: '', branchId: '' });
      await list.reload();
    } catch (err) {
      if (err instanceof ApiError) setFieldErrors(err.fieldErrors);
      setError(err instanceof Error ? err.message : 'Could not create the customer');
    }
  };

  return (
    <>
      <PageTitle>Customers</PageTitle>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card
            actions={
              <form onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); setPage(1); }} className="flex gap-2">
                <input className="input" placeholder="Name, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
                <Button type="submit" variant="secondary">Search</Button>
              </form>
            }
          >
            {list.error && <Alert>{list.error}</Alert>}
            <Table
              rows={list.data?.data ?? []}
              empty="No customers found."
              columns={[
                { header: 'Name', cell: (c) => <Link className="font-medium text-indigo-700 hover:underline" to={`/customers/${c.id}`}>{c.fullName}</Link> },
                { header: 'Email', cell: (c) => c.email ?? '–' },
                { header: 'Phone', cell: (c) => c.phone ?? '–' },
                { header: 'Login', cell: (c) => (c.userId ? 'Yes' : 'No') },
              ]}
            />
            {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
          </Card>
        </div>
        <Card title="New customer (no login)">
          <form onSubmit={create} className="space-y-3">
            {error && <Alert>{error}</Alert>}
            <Field label="Full name" error={fieldErrors.fullName}><input className="input" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
            <Field label="Email (optional)" error={fieldErrors.email}><input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Phone (optional)" error={fieldErrors.phone}><input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            {isSuper && (
              <Field label="Branch" error={fieldErrors.branchId}>
                <select className="input" required value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
                  <option value="">Choose…</option>
                  {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
            )}
            <Button type="submit">Create customer</Button>
          </form>
        </Card>
      </div>
    </>
  );
}

export function CustomerDetailPage() {
  const { customerId = '' } = useParams();
  const customer = useLoad(() => api.get<Customer>(`/customers/${customerId}`), [customerId]);
  const subs = useLoad(() => api.page<Subscription>('/subscriptions', { customerId, pageSize: 100 }), [customerId]);
  const [buying, setBuying] = useState(false);

  if (customer.error) return <Alert>{customer.error}</Alert>;
  if (!customer.data) return <p className="text-sm text-slate-500">Loading…</p>;

  return (
    <>
      <PageTitle actions={<Button onClick={() => setBuying((b) => !b)}>{buying ? 'Close' : 'Buy a plan for this customer'}</Button>}>
        {customer.data.fullName}
      </PageTitle>
      <div className="space-y-4">
        {buying && <BuyPlan customerId={customerId} asOffice />}
        <ContactDetails customer={customer.data} onSaved={customer.reload} />
        <Card title="Subscriptions">
          <Table
            rows={subs.data?.data ?? []}
            empty="No subscriptions."
            columns={[
              { header: 'Service / plan', cell: (s) => <Link className="text-indigo-700 hover:underline" to={`/subscriptions/${s.id}`}>{s.serviceNameSnapshot} – {s.planNameSnapshot}</Link> },
              { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
              { header: 'Price', cell: (s) => formatMoney(s.priceMinorSnapshot) },
            ]}
          />
        </Card>
        <AddressManager customerId={customerId} />
      </div>
    </>
  );
}
