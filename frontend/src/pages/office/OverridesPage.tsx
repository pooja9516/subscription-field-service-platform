import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import type { OverrideRequest } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Alert, Button, Card, PageTitle, Pager, StatusBadge, Table, formatDate, useAction, useLoad } from '../../components/ui';

const PAGE_SIZE = 20;

/**
 * Activation overrides. Branch Admins and Super Admins can REQUEST (from the
 * subscription page); only a Super Admin can decide, and never on their own
 * request (four-eyes). The buttons follow the same rules; the API enforces them.
 */
export function OverridesPage() {
  const { profile } = useAuth();
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useLoad(() => api.page<OverrideRequest>('/activation-overrides', { status, page, pageSize: PAGE_SIZE }), [status, page]);
  const { busy, error, run } = useAction();

  const canDecide = (o: OverrideRequest) => profile?.role === 'SUPER_ADMIN' && o.status === 'PENDING' && o.requestedBy.id !== profile.id;

  const decide = async (o: OverrideRequest, approve: boolean) => {
    const note = window.prompt(approve ? 'Approval note (optional):' : 'Why is it rejected? (3+ characters)');
    if (note === null) return;
    if (!approve && note.trim().length < 3) return;
    const body = note.trim() ? { note: note.trim() } : {};
    const ok = await run(() => api.post(`/activation-overrides/${o.id}/${approve ? 'approve' : 'reject'}`, body));
    if (ok !== undefined) {
      setNotice(approve ? 'Approved: the subscription is now active.' : 'Rejected.');
      await list.reload();
    }
  };

  return (
    <>
      <PageTitle>Activation overrides</PageTitle>
      {notice && <div className="mb-3"><Alert kind="success">{notice}</Alert></div>}
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <Card
        actions={
          <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        }
      >
        {list.error && <Alert>{list.error}</Alert>}
        <Table
          rows={list.data?.data ?? []}
          empty="No override requests."
          columns={[
            { header: 'Subscription', cell: (o) => <Link className="text-indigo-700 hover:underline" to={`/subscriptions/${o.subscriptionId}`}>{o.subscription.customer.fullName} – {o.subscription.serviceNameSnapshot}</Link> },
            { header: 'Status', cell: (o) => <StatusBadge status={o.status} /> },
            { header: 'Reason', cell: (o) => <span className="text-xs">{o.reason}</span> },
            {
              header: 'Missing',
              cell: (o) => (
                <span className="text-xs">
                  {!o.conditions.paymentReceived && <span className="block">Payment not received</span>}
                  {!o.conditions.installationCompleted && <span className="block">Installation not completed</span>}
                  {o.conditions.paymentReceived && o.conditions.installationCompleted && 'Nothing'}
                </span>
              ),
            },
            { header: 'Requested', cell: (o) => <span className="text-xs">{o.requestedBy.fullName}<br />{formatDate(o.requestedAt, true)}</span> },
            { header: 'Decision', cell: (o) => (o.decidedBy ? <span className="text-xs">{o.decidedBy.fullName}<br />{o.decisionNote}</span> : '–') },
            {
              header: '',
              cell: (o) =>
                canDecide(o) ? (
                  <div className="flex gap-1">
                    <Button disabled={busy} onClick={() => void decide(o, true)}>Approve</Button>
                    <Button disabled={busy} variant="danger" onClick={() => void decide(o, false)}>Reject</Button>
                  </div>
                ) : o.status === 'PENDING' && profile?.role === 'SUPER_ADMIN' ? (
                  <span className="text-xs text-slate-500">Your own request: another Super Admin must decide</span>
                ) : null,
            },
          ]}
        />
        {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
      </Card>
    </>
  );
}
