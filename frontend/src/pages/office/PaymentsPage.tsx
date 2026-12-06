import { useState } from 'react';
import { api } from '../../api/client';
import type { Payment, PaymentStatus } from '../../api/types';
import { Alert, Card, PageTitle, Pager, StatusBadge, Table, formatDate, formatMoney, useLoad } from '../../components/ui';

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

  return (
    <>
      <PageTitle>Payments</PageTitle>
      <Card
        actions={
          <>
            <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <label className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={refundOnly} onChange={(e) => { setRefundOnly(e.target.checked); setPage(1); }} /> Needs refund
            </label>
          </>
        }
      >
        {list.error && <Alert>{list.error}</Alert>}
        <Table
          rows={list.data?.data ?? []}
          empty="No payments match."
          columns={[
            { header: 'Created', cell: (p) => formatDate(p.createdAt, true) },
            { header: 'Status', cell: (p) => <StatusBadge status={p.status} /> },
            { header: 'Amount', cell: (p) => formatMoney(p.amountMinor) },
            { header: 'Reported', cell: (p) => (p.reportedAmountMinor !== null ? formatMoney(p.reportedAmountMinor) : '–') },
            { header: 'Provider ref', cell: (p) => <code className="text-xs">{p.providerPaymentId}</code> },
            {
              header: 'Notes',
              cell: (p) => (
                <span className="text-xs">
                  {p.refundRequired && <span className="block font-semibold text-amber-800">Refund needed: {p.refundReason}</span>}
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
