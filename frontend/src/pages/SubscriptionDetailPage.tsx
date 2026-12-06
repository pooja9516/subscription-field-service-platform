import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, newIdempotencyKey } from '../api/client';
import type { Invoice, Payment, Subscription } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Alert, Button, Card, Field, PageTitle, StatusBadge, Table, formatDate, formatMoney, useAction, useLoad } from '../components/ui';

const SIMULATOR_ENABLED = import.meta.env.VITE_ENABLE_PAYMENT_SIMULATOR === 'true';
const OPEN_JOB = ['PENDING', 'ASSIGNED', 'IN_PROGRESS'];

export function SubscriptionDetailPage() {
  const { id = '' } = useParams();
  const { hasRole } = useAuth();
  const isOffice = hasRole('SUPER_ADMIN', 'BRANCH_ADMIN');
  const sub = useLoad(() => api.get<Subscription>(`/subscriptions/${id}`), [id]);
  const invoiceId = sub.data?.invoice?.id;
  const invoice = useLoad(() => (invoiceId ? api.get<Invoice>(`/invoices/${invoiceId}`) : Promise.resolve(null)), [invoiceId]);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = async () => {
    await sub.reload();
    await invoice.reload();
  };

  if (sub.error) return <Alert>{sub.error}</Alert>;
  if (!sub.data) return <p className="text-sm text-slate-500">Loading…</p>;
  const s = sub.data;
  const jobs = s.installationJobs ?? [];
  const canPay = s.status === 'PENDING' && s.invoice?.status === 'OPEN';

  return (
    <>
      <PageTitle actions={<Button variant="secondary" onClick={() => void refresh()}>Refresh</Button>}>
        {s.serviceNameSnapshot} – {s.planNameSnapshot} <StatusBadge status={s.status} />
      </PageTitle>
      {notice && <div className="mb-4"><Alert kind="success">{notice}</Alert></div>}

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Subscription">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Customer</dt><dd>{s.customer?.fullName}</dd>
            <dt className="text-slate-500">Address</dt>
            <dd>{s.address ? `${s.address.line1}, ${s.address.city} ${s.address.postalCode}` : '–'}</dd>
            <dt className="text-slate-500">Price</dt><dd>{formatMoney(s.priceMinorSnapshot)} for {s.durationMonthsSnapshot} months</dd>
            <dt className="text-slate-500">Activated</dt>
            <dd>{s.activatedAt ? `${formatDate(s.activatedAt, true)} (${s.activationType?.toLowerCase()})` : 'Not yet'}</dd>
            <dt className="text-slate-500">Term</dt><dd>{s.startDate ? `${formatDate(s.startDate)} → ${formatDate(s.endDate)}` : 'Starts at activation'}</dd>
            {s.cancelledAt && (<><dt className="text-slate-500">Cancelled</dt><dd>{formatDate(s.cancelledAt, true)} – {s.cancellationReason}</dd></>)}
          </dl>
          {s.status === 'PENDING' && (
            <p className="mt-3 text-xs text-slate-500">Activates automatically once the invoice is paid and the installation is completed.</p>
          )}
          {s.termsSnapshot && (
            <details className="mt-3 text-sm"><summary className="cursor-pointer text-indigo-700">Terms you agreed to</summary><p className="mt-2 whitespace-pre-wrap text-slate-600">{s.termsSnapshot}</p></details>
          )}
        </Card>

        <Card title={invoice.data ? `Invoice ${invoice.data.displayNumber}` : 'Invoice'}>
          {invoice.error && <Alert>{invoice.error}</Alert>}
          {invoice.data && (
            <>
              <p className="mb-2 text-sm">
                {formatMoney(invoice.data.amountMinor)} · <StatusBadge status={invoice.data.status} />
                {invoice.data.paidAt && ` · paid ${formatDate(invoice.data.paidAt, true)}`}
              </p>
              <PaymentsList payments={invoice.data.payments ?? []} onChanged={refresh} />
              {canPay && <PayButton invoiceId={invoice.data.id} onDone={async (msg) => { setNotice(msg); await refresh(); }} />}
            </>
          )}
        </Card>

        <Card title="Installation" actions={isOffice && <Link to={`/jobs?subscriptionId=${s.id}`}><Button variant="ghost">Open in jobs</Button></Link>}>
          <Table
            rows={jobs}
            empty="No installation job yet."
            columns={[
              { header: 'Attempt', cell: (j) => `#${j.attemptNumber}` },
              { header: 'Status', cell: (j) => <StatusBadge status={j.status} /> },
              { header: 'Scheduled', cell: (j) => formatDate(j.scheduledAt ?? j.preferredDate, !!j.scheduledAt) },
              { header: 'Completed', cell: (j) => formatDate(j.completedAt, true) },
            ]}
          />
          {isOffice && s.status === 'PENDING' && !jobs.some((j) => OPEN_JOB.includes(j.status) || j.status === 'COMPLETED') && (
            <CreateJob subscriptionId={s.id} retry={jobs.length > 0} onDone={async () => { setNotice('Installation job created.'); await refresh(); }} />
          )}
        </Card>

        <Card title="Actions">
          <div className="space-y-4">
            {isOffice && s.status === 'PENDING' && (
              <RequestOverride subscriptionId={s.id} onDone={() => setNotice('Override requested. A Super Admin (not you) must approve it.')} />
            )}
            {(s.status === 'PENDING' || s.status === 'ACTIVE') && (
              <CancelSubscription subscriptionId={s.id} onDone={async () => { setNotice('Subscription cancelled.'); await refresh(); }} />
            )}
            {(s.status === 'CANCELLED' || s.status === 'EXPIRED') && <p className="text-sm text-slate-500">No actions for a {s.status.toLowerCase()} subscription.</p>}
          </div>
        </Card>
      </div>
    </>
  );
}

/**
 * Starts a checkout. The Idempotency-Key is kept until the server answers, so a
 * double click or a retry after a network error re-uses it and can never create
 * two payments; after an answer, the next attempt gets a new key.
 */
function PayButton({ invoiceId, onDone }: { invoiceId: string; onDone: (msg: string) => Promise<void> }) {
  const key = useRef(newIdempotencyKey('pay'));
  const { busy, error, run } = useAction();
  const pay = async () => {
    const result = await run(() => api.post<{ payment: Payment; checkoutUrl: string }>(`/invoices/${invoiceId}/payments`, {}, { 'Idempotency-Key': key.current }));
    if (result) {
      key.current = newIdempotencyKey('pay');
      await onDone(
        SIMULATOR_ENABLED
          ? 'Payment started. Use the simulator below to make the mock provider send its webhook.'
          : `Payment started. Complete it at the provider: ${result.checkoutUrl}`,
      );
    }
  };
  return (
    <div className="mt-3 space-y-2">
      {error && <Alert>{error}</Alert>}
      <Button onClick={() => void pay()} disabled={busy}>{busy ? 'Starting…' : 'Pay now'}</Button>
    </div>
  );
}

function PaymentsList({ payments, onChanged }: { payments: Payment[]; onChanged: () => Promise<void> }) {
  if (payments.length === 0) return <p className="text-sm text-slate-500">No payment attempts yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {payments.map((p) => (
        <li key={p.id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={p.status} /> {formatMoney(p.amountMinor)} · {formatDate(p.createdAt, true)}
            {p.refundRequired && <StatusBadge status="REFUND_REQUIRED" />}
          </div>
          {p.failureReason && <p className="text-xs text-rose-700">{p.failureReason}</p>}
          {p.refundReason && <p className="text-xs text-amber-800">Refund: {p.refundReason}</p>}
          {SIMULATOR_ENABLED && p.status === 'PENDING' && <Simulator paymentId={p.id} onDone={onChanged} />}
        </li>
      ))}
    </ul>
  );
}

/** Demo only: asks the backend to make the mock provider deliver a real, signed webhook. */
function Simulator({ paymentId, onDone }: { paymentId: string; onDone: () => Promise<void> }) {
  const [deliveries, setDeliveries] = useState(1);
  const [delaySeconds, setDelay] = useState(0);
  const { busy, error, run } = useAction();
  const fire = async (outcome: 'success' | 'failure' | 'amount_mismatch') => {
    const ok = await run(() => api.post(`/dev/mock-payments/${paymentId}/simulate`, { outcome, deliveries, delaySeconds }));
    if (ok !== undefined) {
      if (delaySeconds > 0) setTimeout(() => void onDone(), (delaySeconds + 1) * 1000);
      await onDone();
    }
  };
  return (
    <div className="mt-2 rounded bg-slate-50 p-2">
      <p className="mb-1 text-xs font-semibold text-slate-600">Mock provider (demo)</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">Deliveries <input className="input w-16" type="number" min={1} max={5} value={deliveries} onChange={(e) => setDeliveries(Number(e.target.value))} /></label>
        <label className="text-xs">Delay (s) <input className="input w-16" type="number" min={0} max={60} value={delaySeconds} onChange={(e) => setDelay(Number(e.target.value))} /></label>
        <Button disabled={busy} onClick={() => void fire('success')}>Succeed</Button>
        <Button disabled={busy} variant="danger" onClick={() => void fire('failure')}>Fail</Button>
        <Button disabled={busy} variant="secondary" onClick={() => void fire('amount_mismatch')}>Wrong amount</Button>
      </div>
    </div>
  );
}

function CreateJob({ subscriptionId, retry, onDone }: { subscriptionId: string; retry: boolean; onDone: () => Promise<void> }) {
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const create = async () => {
    const ok = await run(() => api.post('/installation-jobs', { subscriptionId, ...(notes.trim() ? { notes: notes.trim() } : {}) }));
    if (ok !== undefined) await onDone();
  };
  return (
    <div className="mt-3 space-y-2">
      {error && <Alert>{error}</Alert>}
      <Field label="Notes for the engineer (optional)"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <Button disabled={busy} onClick={() => void create()}>{retry ? 'Create new attempt' : 'Create installation job'}</Button>
    </div>
  );
}

function RequestOverride({ subscriptionId, onDone }: { subscriptionId: string; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const submit = async () => {
    const ok = await run(() => api.post('/activation-overrides', { subscriptionId, reason }));
    if (ok !== undefined) { setReason(''); onDone(); }
  };
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Request activation override</h3>
      {error && <Alert>{error}</Alert>}
      <textarea className="input" rows={2} placeholder="Why should this activate before payment/installation? (10+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="secondary" disabled={busy || reason.trim().length < 10} onClick={() => void submit()}>Request override</Button>
    </div>
  );
}

function CancelSubscription({ subscriptionId, onDone }: { subscriptionId: string; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const submit = async () => {
    if (!window.confirm('Cancel this subscription? This cannot be undone.')) return;
    const ok = await run(() => api.post(`/subscriptions/${subscriptionId}/cancel`, { reason }));
    if (ok !== undefined) await onDone();
  };
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Cancel subscription</h3>
      {error && <Alert>{error}</Alert>}
      <input className="input" placeholder="Reason (3+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>Cancel subscription</Button>
    </div>
  );
}
