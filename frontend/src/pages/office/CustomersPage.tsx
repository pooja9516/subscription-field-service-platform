import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { Branch, Customer, Subscription } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Field, Loading, PageTitle, Pager, StatusBadge, Table, formatMoney, useLoad } from '../../components/ui';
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
      <PageTitle description="Search customers, open their details, or add one who has no login.">Customers</PageTitle>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card
            title={list.data ? `${list.data.meta.total} customer${list.data.meta.total === 1 ? '' : 's'}` : 'Customers'}
            actions={
              <form onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); setPage(1); }} className="flex gap-2">
                <input className="input sm:w-56" placeholder="Name, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
                <Button type="submit" variant="secondary">{icons.search({ className: 'h-4 w-4' })}Search</Button>
              </form>
            }
          >
            {list.error && <div className="mb-4"><Alert>{list.error}</Alert></div>}
            <Table
              loading={list.loading}
              rows={list.data?.data ?? []}
              empty="No customers found."
              columns={[
                { header: 'Name', cell: (c) => (
                  <Link className="group flex items-center gap-3" to={`/customers/${c.id}`}>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-100 to-violet-100 text-xs font-bold text-indigo-700">{c.fullName.charAt(0).toUpperCase()}</span>
                    <span className="font-semibold text-slate-900 group-hover:text-indigo-600">{c.fullName}</span>
                  </Link>
                ) },
                { header: 'Email', cell: (c) => c.email ?? '–' },
                { header: 'Phone', cell: (c) => c.phone ?? '–' },
                { header: 'Login', cell: (c) => (c.userId ? <span className="inline-flex items-center gap-1 text-emerald-700">{icons.check({ className: 'h-4 w-4' })}Yes</span> : <span className="text-slate-400">No</span>) },
              ]}
            />
            {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
          </Card>
        </div>
        <Card title={<span className="flex items-center gap-2">{icons.plus({ className: 'h-4 w-4 text-indigo-500' })}New customer (no login)</span>}>
          <form onSubmit={create} className="space-y-4">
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
            <Button type="submit" className="w-full">Create customer</Button>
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
  if (!customer.data) return <Loading>Loading customer…</Loading>;

  return (
    <>
      <Link to="/customers" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 transition hover:text-indigo-600">
        {icons.chevronRight({ className: 'h-4 w-4 rotate-180' })}Customers
      </Link>
      <PageTitle
        description={customer.data.userId ? 'Has a login account.' : 'No login account: staff manage this customer.'}
        actions={<Button variant={buying ? 'secondary' : 'primary'} onClick={() => setBuying((b) => !b)}>{buying ? 'Close' : <>{icons.plus({ className: 'h-4 w-4' })}Buy a plan for this customer</>}</Button>}
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-base font-bold text-white">{customer.data.fullName.charAt(0).toUpperCase()}</span>
        {customer.data.fullName}
      </PageTitle>
      <div className="space-y-4">
        {buying && <BuyPlan customerId={customerId} asOffice />}
        <ContactDetails customer={customer.data} onSaved={customer.reload} />
        <Card title="Subscriptions">
          <Table
            loading={subs.loading}
            rows={subs.data?.data ?? []}
            empty="No subscriptions."
            columns={[
              { header: 'Service / plan', cell: (s) => <Link className="font-semibold text-slate-900 hover:text-indigo-600" to={`/subscriptions/${s.id}`}>{s.serviceNameSnapshot} – {s.planNameSnapshot}</Link> },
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
