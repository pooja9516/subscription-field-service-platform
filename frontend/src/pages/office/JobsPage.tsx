import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../api/client';
import type { InstallationJob, JobStatus, User } from '../../api/types';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Field, Modal, PageTitle, Pager, StatCard, StatGrid, StatusBadge, Table, formatDate, useAction, useDialog, useLoad, useTotals } from '../../components/ui';

const STATUSES: JobStatus[] = ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED'];
const PAGE_SIZE = 20;

const STATS = [
  { status: 'PENDING', label: 'Pending', icon: icons.clock, tone: 'amber' },
  { status: 'ASSIGNED', label: 'Assigned', icon: icons.engineer, tone: 'sky' },
  { status: 'IN_PROGRESS', label: 'In progress', icon: icons.jobs, tone: 'indigo' },
  { status: 'COMPLETED', label: 'Completed', icon: icons.check, tone: 'emerald' },
] as const;

export function JobsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const subscriptionId = params.get('subscriptionId') ?? '';
  const unassigned = params.get('unassigned') === 'true';
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<InstallationJob | null>(null);

  const jobs = useLoad(
    () => api.page<InstallationJob>('/installation-jobs', { status, subscriptionId, unassigned: unassigned || undefined, page, pageSize: PAGE_SIZE }),
    [status, subscriptionId, unassigned, page],
  );
  const totals = useTotals('/installation-jobs', Object.fromEntries(STATS.map((s) => [s.status, { status: s.status }])), []);
  const engineers = useLoad(() => api.page<User>('/users', { role: 'FIELD_ENGINEER', isActive: true, pageSize: 100 }), []);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
    setPage(1);
  };

  const afterChange = async () => {
    setSelected(null);
    await Promise.all([jobs.reload(), totals.reload()]);
  };

  return (
    <>
      <PageTitle description="Schedule installations, assign field engineers and follow every visit.">Installation jobs</PageTitle>

      <StatGrid>
        {STATS.map((s) => (
          <StatCard
            key={s.status}
            label={s.label}
            tone={s.tone}
            icon={s.icon({ className: 'h-5 w-5' })}
            value={totals.error ? '–' : totals.data?.[s.status]}
            active={status === s.status}
            onClick={() => setFilter('status', status === s.status ? '' : s.status)}
          />
        ))}
      </StatGrid>

      <Card
        title={subscriptionId ? 'Jobs for one subscription' : 'All jobs'}
        actions={
          <>
            <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => setFilter('status', e.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <label className="chip">
              <input type="checkbox" checked={unassigned} onChange={(e) => setFilter('unassigned', e.target.checked ? 'true' : '')} /> Unassigned only
            </label>
            {subscriptionId && <Button variant="secondary" onClick={() => setFilter('subscriptionId', '')}>Clear subscription filter</Button>}
          </>
        }
      >
        {jobs.error && <div className="mb-4"><Alert>{jobs.error}</Alert></div>}
        <Table
          loading={jobs.loading}
          rows={jobs.data?.data ?? []}
          empty="No jobs match."
          columns={[
            { header: 'Customer', cell: (j) => <Link className="font-semibold text-slate-900 hover:text-indigo-600" to={`/subscriptions/${j.subscriptionId}`}>{j.subscription.customer?.fullName ?? 'View'}</Link> },
            { header: 'Service', cell: (j) => <span className="whitespace-nowrap">{j.subscription.serviceNameSnapshot} <span className="text-xs text-slate-400">#{j.attemptNumber}</span></span> },
            { header: 'Address', cell: (j) => (j.subscription.address ? `${j.subscription.address.line1}, ${j.subscription.address.city}` : '–') },
            { header: 'Status', cell: (j) => <StatusBadge status={j.status} /> },
            { header: 'Engineer', cell: (j) => j.assignedEngineer?.fullName ? <span className="flex items-center gap-2 whitespace-nowrap"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-sky-50 text-[10px] font-bold text-sky-700 ring-1 ring-sky-100">{j.assignedEngineer.fullName.charAt(0)}</span>{j.assignedEngineer.fullName}</span> : <span className="text-slate-400 italic">Unassigned</span> },
            { header: 'When', cell: (j) => <span className="whitespace-nowrap">{j.scheduledAt ? formatDate(j.scheduledAt, true) : <span className="text-slate-500">Preferred: {formatDate(j.preferredDate)}</span>}</span> },
            {
              header: '',
              cell: (j) =>
                j.status === 'PENDING' || j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS' ? (
                  <Button variant="secondary" className="px-3 py-1.5" onClick={() => setSelected(j)}>Manage</Button>
                ) : j.failureReason ? <span className="text-xs text-rose-700">{j.failureReason}</span> : null,
            },
          ]}
        />
        {jobs.data && <Pager page={page} pageSize={PAGE_SIZE} total={jobs.data.meta.total} onPage={setPage} />}
      </Card>

      {selected && (
        <div>
          <ManageJob job={selected} engineers={(engineers.data?.data ?? []).filter((e) => !selected.subscription.customer || e.branchId === selected.subscription.customer.branchId)} onClose={() => setSelected(null)} onDone={afterChange} />
        </div>
      )}
    </>
  );
}

function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * Assign / cancel. Both send the job `version` shown on screen: if anyone
 * (another admin, or an engineer syncing) changed the job meanwhile, the API
 * answers 409 and we show the message instead of overwriting their change.
 */
function ManageJob({ job, engineers, onClose, onDone }: { job: InstallationJob; engineers: User[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [engineerId, setEngineerId] = useState(job.assignedEngineerId ?? '');
  const [when, setWhen] = useState(toLocalInput(job.scheduledAt));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const dialog = useDialog();
  const canAssign = job.status === 'PENDING' || job.status === 'ASSIGNED';

  const assign = async () => {
    const ok = await run(() =>
      api.post(`/installation-jobs/${job.id}/assign`, { engineerId, version: job.version, scheduledAt: new Date(when).toISOString() }),
    );
    if (ok !== undefined) await onDone();
  };
  const cancel = async () => {
    if (!(await dialog.confirm({ title: 'Cancel this installation job?', message: 'The engineer will no longer see it. A new attempt can be created from the subscription page.', confirmLabel: 'Cancel job', danger: true }))) return;
    const ok = await run(() => api.post(`/installation-jobs/${job.id}/cancel`, { version: job.version, reason }));
    if (ok !== undefined) await onDone();
  };

  return (
    <Modal size="lg" title={`Job #${job.attemptNumber} – ${job.subscription.customer?.fullName ?? ''}`} onClose={onClose}>
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
        <StatusBadge status={job.status} />
        <span>{job.subscription.serviceNameSnapshot}</span>
        {job.subscription.address && <span className="flex items-center gap-1">{icons.details({ className: 'h-4 w-4 text-slate-400' })}{job.subscription.address.line1}, {job.subscription.address.city}</span>}
      </div>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid gap-6 md:grid-cols-2 md:divide-x md:divide-slate-100">
        {canAssign ? (
          <div className="space-y-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">{icons.engineer({ className: 'h-4 w-4 text-indigo-500' })}{job.assignedEngineerId ? 'Reassign' : 'Assign'}</h3>
            <Field label="Field engineer (same branch, active)">
              <select className="input" value={engineerId} onChange={(e) => setEngineerId(e.target.value)}>
                <option value="">Choose…</option>
                {engineers.map((e) => <option key={e.id} value={e.id}>{e.fullName}</option>)}
              </select>
            </Field>
            <Field label="Scheduled for">
              <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </Field>
            <Button disabled={busy || !engineerId || !when} onClick={() => void assign()}>Save assignment</Button>
          </div>
        ) : (
          <p className="flex items-start gap-2 rounded-lg bg-indigo-50 p-3 text-sm text-indigo-800">{icons.info({ className: 'h-4 w-4 shrink-0' })}The engineer has started this job; it can no longer be reassigned.</p>
        )}
        <div className="space-y-3 md:pl-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-700">{icons.cancel({ className: 'h-4 w-4' })}Cancel job</h3>
          <input className="input" placeholder="Reason (3+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void cancel()}>Cancel job</Button>
          <p className="text-xs text-slate-500">A new attempt can then be created from the subscription page.</p>
        </div>
      </div>
      <div className="mt-6 flex justify-end border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}
