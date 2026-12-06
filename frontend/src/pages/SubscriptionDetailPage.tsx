import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, newIdempotencyKey } from '../api/client';
import type { Invoice, Payment, Subscription } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { icons } from '../components/icons';
import { Alert, Button, Card, Field, InfoList, Loading, PageTitle, StatusBadge, Table, formatDate, formatMoney, useAction, useDialog, useLoad } from '../components/ui';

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
  if (!sub.data) return <Loading>Loading subscription…</Loading>;
  const s = sub.data;
  const jobs = s.installationJobs ?? [];
  const canPay = s.status === 'PENDING' && s.invoice?.status === 'OPEN';

  return (
    <>
      <Link to="/subscriptions" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 transition hover:text-indigo-600">
        {icons.chevronRight({ className: 'h-4 w-4 rotate-180' })}Subscriptions
      </Link>
      <PageTitle
        description={<>Created {formatDate(s.createdAt)} · {formatMoney(s.priceMinorSnapshot)} for {s.durationMonthsSnapshot} months</>}
        actions={<Button variant="secondary" onClick={() => void refresh()}>{icons.refresh({ className: 'h-4 w-4' })}Refresh</Button>}
      >
        {s.serviceNameSnapshot} – {s.planNameSnapshot} <StatusBadge status={s.status} />
      </PageTitle>
      {notice && <div className="mb-4"><Alert kind="success">{notice}</Alert></div>}

      {(s.status === 'PENDING' || s.status === 'ACTIVE') && <Progress paid={s.invoice?.status === 'PAID'} installed={jobs.some((j) => j.status === 'COMPLETED')} active={s.status === 'ACTIVE'} />}

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Subscription">
          <InfoList
            items={[
              ['Customer', s.customer?.fullName],
              ['Address', s.address ? `${s.address.line1}, ${s.address.city} ${s.address.postalCode}` : '–'],
              ['Price', `${formatMoney(s.priceMinorSnapshot)} for ${s.durationMonthsSnapshot} months`],
              ['Activated', s.activatedAt ? `${formatDate(s.activatedAt, true)} (${s.activationType?.toLowerCase()})` : 'Not yet'],
              ['Term', s.startDate ? `${formatDate(s.startDate)} → ${formatDate(s.endDate)}` : 'Starts at activation'],
              ...(s.cancelledAt ? [['Cancelled', `${formatDate(s.cancelledAt, true)} – ${s.cancellationReason}`] as [string, string]] : []),
            ]}
          />
          {s.status === 'PENDING' && (
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">{icons.info({ className: 'h-4 w-4 shrink-0 text-slate-400' })}Activates automatically once the invoice is paid and the installation is completed.</p>
          )}
          {s.termsSnapshot && (
            <details className="mt-3 text-sm"><summary className="cursor-pointer text-indigo-600">Terms you agreed to</summary><p className="mt-2 rounded-lg bg-slate-50 p-3 whitespace-pre-wrap text-slate-600">{s.termsSnapshot}</p></details>
          )}
        </Card>

        <Card title={invoice.data ? `Invoice ${invoice.data.displayNumber}` : 'Invoice'}>
          {invoice.error && <Alert>{invoice.error}</Alert>}
          {invoice.data && (
            <>
              <div className="mb-4 flex flex-wrap items-end justify-between gap-2 rounded-xl bg-gradient-to-br from-slate-50 to-indigo-50/60 p-4 ring-1 ring-slate-100">
                <div>
                  <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Amount</p>
                  <p className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{formatMoney(invoice.data.amountMinor)}</p>
                </div>
                <div className="text-right text-xs text-slate-500">
                  <StatusBadge status={invoice.data.status} />
                  {invoice.data.paidAt && <span className="mt-1 block">paid {formatDate(invoice.data.paidAt, true)}</span>}
                </div>
              </div>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Payment attempts</h3>
              <PaymentsList payments={invoice.data.payments ?? []} onChanged={refresh} />
              {canPay && <PayButton invoiceId={invoice.data.id} onDone={async (msg) => { setNotice(msg); await refresh(); }} />}
            </>
          )}
        </Card>

        <Card title="Installation" actions={isOffice && <Link to={`/jobs?subscriptionId=${s.id}`}><Button variant="ghost">Open in jobs{icons.chevronRight({ className: 'h-4 w-4' })}</Button></Link>}>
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
            {(s.status === 'CANCELLED' || s.status === 'EXPIRED') && <p className="rounded-lg bg-slate-50 p-4 text-center text-sm text-slate-500">No actions for a {s.status.toLowerCase()} subscription.</p>}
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
      <Button onClick={() => void pay()} disabled={busy} className="w-full sm:w-auto">{busy ? 'Starting…' : 'Pay now'}</Button>
    </div>
  );
}

function PaymentsList({ payments, onChanged }: { payments: Payment[]; onChanged: () => Promise<void> }) {
  if (payments.length === 0) return <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-sm text-slate-500">No payment attempts yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {payments.map((p) => (
        <li key={p.id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={p.status} /> <span className="font-semibold text-slate-900 tabular-nums">{formatMoney(p.amountMinor)}</span> <span className="text-slate-500">· {formatDate(p.createdAt, true)}</span>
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
    <div className="mt-3 rounded-lg border border-dashed border-indigo-200 bg-white p-3">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-indigo-700">{icons.bolt({ className: 'h-3.5 w-3.5' })}Mock provider (demo)</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-medium text-slate-600">Deliveries <input className="input mt-1 w-20" type="number" min={1} max={5} value={deliveries} onChange={(e) => setDeliveries(Number(e.target.value))} /></label>
        <label className="text-xs font-medium text-slate-600">Delay (s) <input className="input mt-1 w-20" type="number" min={0} max={60} value={delaySeconds} onChange={(e) => setDelay(Number(e.target.value))} /></label>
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
    <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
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
      <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">{icons.overrides({ className: 'h-4 w-4 text-indigo-500' })}Request activation override</h3>
      {error && <Alert>{error}</Alert>}
      <textarea className="input" rows={2} placeholder="Why should this activate before payment/installation? (10+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="secondary" disabled={busy || reason.trim().length < 10} onClick={() => void submit()}>Request override</Button>
    </div>
  );
}

function CancelSubscription({ subscriptionId, onDone }: { subscriptionId: string; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const dialog = useDialog();
  const submit = async () => {
    if (!(await dialog.confirm({ title: 'Cancel this subscription?', message: 'This cannot be undone.', confirmLabel: 'Cancel subscription', danger: true }))) return;
    const ok = await run(() => api.post(`/subscriptions/${subscriptionId}/cancel`, { reason }));
    if (ok !== undefined) await onDone();
  };
  return (
    <div className="space-y-2 rounded-xl border border-rose-100 bg-rose-50/40 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-700">{icons.cancel({ className: 'h-4 w-4' })}Cancel subscription</h3>
      {error && <Alert>{error}</Alert>}
      <input className="input" placeholder="Reason (3+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>Cancel subscription</Button>
    </div>
  );
}

/** Where a pending subscription stands: paid, installed, active. */
function Progress({ paid, installed, active }: { paid: boolean; installed: boolean; active: boolean }) {
  const steps = [
    { label: 'Invoice paid', done: paid || active, icon: icons.payments },
    { label: 'Installation completed', done: installed || active, icon: icons.jobs },
    { label: 'Subscription active', done: active, icon: icons.check },
  ];
  return (
    <ol className="mb-6 grid gap-3 sm:grid-cols-3">
      {steps.map((st, i) => (
        <li key={st.label} className={`flex items-center gap-3 rounded-xl border p-3 text-sm ${st.done ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'}`}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${st.done ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-400'}`}>
            {st.done ? icons.check({ className: 'h-4 w-4' }) : st.icon({ className: 'h-4 w-4' })}
          </span>
          <span>
            <span className="block text-xs text-slate-400">Step {i + 1}</span>
            <span className={`font-medium ${st.done ? 'text-emerald-800' : 'text-slate-600'}`}>{st.label}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
