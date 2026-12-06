import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/client';
import type { OverrideRequest } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Alert, Button, Card, PageTitle, Pager, StatusBadge, Table, formatDate, useAction, useDialog, useLoad } from '../../components/ui';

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
  const dialog = useDialog();

  const canDecide = (o: OverrideRequest) => profile?.role === 'SUPER_ADMIN' && o.status === 'PENDING' && o.requestedBy.id !== profile.id;

  const decide = async (o: OverrideRequest, approve: boolean) => {
    const note = await dialog.prompt(
      approve
        ? { title: 'Approve this override?', message: 'The subscription becomes active straight away, before payment or installation.', inputLabel: 'Approval note (optional)', confirmLabel: 'Approve' }
        : { title: 'Reject this override?', message: 'The subscription stays pending.', inputLabel: 'Why is it rejected? (3+ characters)', confirmLabel: 'Reject', danger: true, minLength: 3 },
    );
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
      <PageTitle description="Requests to activate a subscription early. A Super Admin decides, never on their own request.">Activation overrides</PageTitle>
      {notice && <div className="mb-3"><Alert kind="success">{notice}</Alert></div>}
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <Card
        title="Requests"
        actions={
          <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        }
      >
        {list.error && <div className="mb-4"><Alert>{list.error}</Alert></div>}
        <Table
          loading={list.loading}
          rows={list.data?.data ?? []}
          empty="No override requests."
          columns={[
            { header: 'Subscription', cell: (o) => <Link className="font-semibold text-slate-900 hover:text-indigo-600" to={`/subscriptions/${o.subscriptionId}`}>{o.subscription.customer.fullName} – {o.subscription.serviceNameSnapshot}</Link> },
            { header: 'Status', cell: (o) => <StatusBadge status={o.status} /> },
            { header: 'Reason', cell: (o) => <span className="block max-w-xs text-xs text-slate-600">{o.reason}</span> },
            {
              header: 'Missing',
              cell: (o) => (
                <span className="text-xs">
                  {!o.conditions.paymentReceived && <span className="mb-1 block w-fit rounded-md bg-amber-50 px-1.5 py-0.5 font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-200">Payment not received</span>}
                  {!o.conditions.installationCompleted && <span className="block w-fit rounded-md bg-amber-50 px-1.5 py-0.5 font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-200">Installation not completed</span>}
                  {o.conditions.paymentReceived && o.conditions.installationCompleted && <span className="text-slate-400">Nothing</span>}
                </span>
              ),
            },
            { header: 'Requested', cell: (o) => <span className="text-xs whitespace-nowrap"><span className="font-medium text-slate-800">{o.requestedBy.fullName}</span><br /><span className="text-slate-500">{formatDate(o.requestedAt, true)}</span></span> },
            { header: 'Decision', cell: (o) => (o.decidedBy ? <span className="text-xs"><span className="font-medium text-slate-800">{o.decidedBy.fullName}</span><br /><span className="text-slate-500">{o.decisionNote}</span></span> : '–') },
            {
              header: '',
              cell: (o) =>
                canDecide(o) ? (
                  <div className="flex gap-2">
                    <Button disabled={busy} onClick={() => void decide(o, true)}>Approve</Button>
                    <Button disabled={busy} variant="danger" onClick={() => void decide(o, false)}>Reject</Button>
                  </div>
                ) : o.status === 'PENDING' && profile?.role === 'SUPER_ADMIN' ? (
                  <span className="block max-w-[12rem] text-xs text-slate-500 italic">Your own request: another Super Admin must decide</span>
                ) : null,
            },
          ]}
        />
        {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
      </Card>
    </>
  );
}
