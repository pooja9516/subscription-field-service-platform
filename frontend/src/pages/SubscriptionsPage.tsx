import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { Subscription, SubscriptionStatus } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { icons } from '../components/icons';
import { Alert, Button, Card, PageTitle, Pager, StatCard, StatGrid, StatusBadge, Table, formatDate, formatMoney, useLoad, useTotals } from '../components/ui';

const STATUSES: SubscriptionStatus[] = ['PENDING', 'ACTIVE', 'CANCELLED', 'EXPIRED'];
const PAGE_SIZE = 20;

const STATS = [
  { status: 'ACTIVE', label: 'Active', icon: icons.check, tone: 'emerald' },
  { status: 'PENDING', label: 'Pending', icon: icons.clock, tone: 'amber' },
  { status: 'CANCELLED', label: 'Cancelled', icon: icons.cancel, tone: 'slate' },
  { status: 'EXPIRED', label: 'Expired', icon: icons.audit, tone: 'rose' },
] as const;

/** Customers see their own subscriptions; office staff see their branch (or all, for Super Admin). */
export function SubscriptionsPage() {
  const { profile, hasRole } = useAuth();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useLoad(() => api.page<Subscription>('/subscriptions', { status, page, pageSize: PAGE_SIZE }), [status, page]);
  const totals = useTotals('/subscriptions', Object.fromEntries(STATS.map((s) => [s.status, { status: s.status }])), []);
  const isCustomer = profile?.role === 'CUSTOMER';
  const pick = (s: string) => { setStatus(s); setPage(1); };

  return (
    <>
      <PageTitle
        description={isCustomer ? 'Your plans, their invoices and installation progress.' : 'Every subscription in your scope, with invoice status and term.'}
        actions={isCustomer && <Link to="/buy"><Button>{icons.plus({ className: 'h-4 w-4' })}Buy a plan</Button></Link>}
      >
        {isCustomer ? 'My subscriptions' : 'Subscriptions'}
      </PageTitle>

      <StatGrid>
        {STATS.map((s) => (
          <StatCard
            key={s.status}
            label={s.label}
            tone={s.tone}
            icon={s.icon({ className: 'h-5 w-5' })}
            value={totals.error ? '–' : totals.data?.[s.status]}
            active={status === s.status}
            onClick={() => pick(status === s.status ? '' : s.status)}
          />
        ))}
      </StatGrid>

      <Card
        title={status ? `${status.charAt(0)}${status.slice(1).toLowerCase()} subscriptions` : 'All subscriptions'}
        actions={
          <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => pick(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        }
      >
        {list.error && <div className="mb-4"><Alert>{list.error}</Alert></div>}
        <Table
          loading={list.loading}
          rows={list.data?.data ?? []}
          empty={isCustomer ? 'You have no subscriptions yet. Buy a plan to get started.' : 'No subscriptions match.'}
          columns={[
            {
              header: 'Service / plan',
              cell: (s) => (
                <Link className="group flex items-center gap-3" to={`/subscriptions/${s.id}`}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 ring-1 ring-indigo-100">{icons.subscriptions({ className: 'h-4 w-4' })}</span>
                  <span className="font-semibold text-slate-900 group-hover:text-indigo-600">{s.serviceNameSnapshot} – {s.planNameSnapshot}</span>
                </Link>
              ),
            },
            { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
            { header: 'Price', cell: (s) => <span className="font-medium text-slate-900 tabular-nums">{formatMoney(s.priceMinorSnapshot)}</span> },
            { header: 'Invoice', cell: (s) => (s.invoice ? <StatusBadge status={s.invoice.status} /> : '–') },
            { header: 'Term', cell: (s) => <span className="whitespace-nowrap">{s.startDate ? `${formatDate(s.startDate)} → ${formatDate(s.endDate)}` : `${s.durationMonthsSnapshot} months from activation`}</span> },
            ...(hasRole('SUPER_ADMIN', 'BRANCH_ADMIN') ? [{ header: 'Customer', cell: (s: Subscription) => <Link className="link" to={`/customers/${s.customerId}`}>View</Link> }] : []),
            { header: 'Created', cell: (s) => <span className="whitespace-nowrap text-slate-500">{formatDate(s.createdAt)}</span> },
          ]}
        />
        {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
      </Card>
    </>
  );
}
