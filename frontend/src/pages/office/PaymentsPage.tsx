import { useState } from 'react';
import { api } from '../../api/client';
import type { Payment, PaymentStatus } from '../../api/types';
import { icons } from '../../components/icons';
import { Alert, Card, PageTitle, Pager, StatCard, StatGrid, StatusBadge, Table, formatDate, formatMoney, useLoad, useTotals } from '../../components/ui';

const STATUSES: PaymentStatus[] = ['PENDING', 'SUCCEEDED', 'FAILED', 'AMOUNT_MISMATCH'];
const PAGE_SIZE = 20;

/**
 * Payments, plus the refund review queue (assumption A11: the system only FLAGS
 * money that needs refunding, e.g. paid after cancellation or a second success;
 * the refund itself happens outside the system).
 */
export function PaymentsPage() {
  const [status, setStatus] = useState('');
  const [refundOnly, setRefundOnly] = useState(false);
  const [page, setPage] = useState(1);
  const list = useLoad(
    () => api.page<Payment>('/payments', { status, refundRequired: refundOnly || undefined, page, pageSize: PAGE_SIZE }),
    [status, refundOnly, page],
  );

  const totals = useTotals('/payments', {
    SUCCEEDED: { status: 'SUCCEEDED' },
    PENDING: { status: 'PENDING' },
    FAILED: { status: 'FAILED' },
    REFUND: { refundRequired: true },
  }, []);
  const pickStatus = (s: string) => { setRefundOnly(false); setStatus(status === s ? '' : s); setPage(1); };
  const value = (k: string) => (totals.error ? '–' : totals.data?.[k]);

  return (
    <>
      <PageTitle description="Every checkout attempt and what the payment provider reported back.">Payments</PageTitle>

      <StatGrid>
        <StatCard label="Succeeded" tone="emerald" icon={icons.check({ className: 'h-5 w-5' })} value={value('SUCCEEDED')} active={status === 'SUCCEEDED' && !refundOnly} onClick={() => pickStatus('SUCCEEDED')} />
        <StatCard label="Pending" tone="amber" icon={icons.clock({ className: 'h-5 w-5' })} value={value('PENDING')} active={status === 'PENDING' && !refundOnly} onClick={() => pickStatus('PENDING')} />
        <StatCard label="Failed" tone="rose" icon={icons.cancel({ className: 'h-5 w-5' })} value={value('FAILED')} active={status === 'FAILED' && !refundOnly} onClick={() => pickStatus('FAILED')} />
        <StatCard label="Needs refund" tone="sky" icon={icons.rupee({ className: 'h-5 w-5' })} value={value('REFUND')} hint="Review queue" active={refundOnly} onClick={() => { setStatus(''); setRefundOnly(!refundOnly); setPage(1); }} />
      </StatGrid>

      <Card
        title={refundOnly ? 'Payments that need a refund' : 'All payments'}
        actions={
          <>
            <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <label className="chip">
              <input type="checkbox" checked={refundOnly} onChange={(e) => { setRefundOnly(e.target.checked); setPage(1); }} /> Needs refund
            </label>
          </>
        }
      >
        {list.error && <div className="mb-4"><Alert>{list.error}</Alert></div>}
        <Table
          loading={list.loading}
          rows={list.data?.data ?? []}
          empty="No payments match."
          columns={[
            { header: 'Created', cell: (p) => <span className="whitespace-nowrap text-slate-500">{formatDate(p.createdAt, true)}</span> },
            { header: 'Status', cell: (p) => <StatusBadge status={p.status} /> },
            { header: 'Amount', cell: (p) => <span className="font-semibold text-slate-900 tabular-nums">{formatMoney(p.amountMinor)}</span> },
            { header: 'Reported', cell: (p) => (p.reportedAmountMinor !== null ? formatMoney(p.reportedAmountMinor) : '–') },
            { header: 'Provider ref', cell: (p) => <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">{p.providerPaymentId}</code> },
            {
              header: 'Notes',
              cell: (p) => (
                <span className="text-xs">
                  {p.refundRequired && <span className="mb-1 inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800 ring-1 ring-amber-200">{icons.alert({ className: 'h-3.5 w-3.5' })}Refund needed: {p.refundReason}</span>}
                  {p.failureReason && <span className="block text-rose-700">{p.failureReason}</span>}
                </span>
              ),
            },
          ]}
        />
        {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
      </Card>
    </>
  );
}
