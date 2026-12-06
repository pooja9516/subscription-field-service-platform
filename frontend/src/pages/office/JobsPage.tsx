import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../api/client';
import type { InstallationJob, JobStatus, User } from '../../api/types';
import { Alert, Button, Card, Field, PageTitle, Pager, StatusBadge, Table, formatDate, useAction, useLoad } from '../../components/ui';

const STATUSES: JobStatus[] = ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED'];
const PAGE_SIZE = 20;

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
  const engineers = useLoad(() => api.page<User>('/users', { role: 'FIELD_ENGINEER', isActive: true, pageSize: 100 }), []);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
    setPage(1);
  };

  const afterChange = async () => {
    setSelected(null);
    await jobs.reload();
  };

  return (
    <>
      <PageTitle>Installation jobs</PageTitle>
      <Card
        actions={
          <>
            <select aria-label="Status filter" className="input w-auto" value={status} onChange={(e) => setFilter('status', e.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <label className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={unassigned} onChange={(e) => setFilter('unassigned', e.target.checked ? 'true' : '')} /> Unassigned only
            </label>
            {subscriptionId && <Button variant="secondary" onClick={() => setFilter('subscriptionId', '')}>Clear subscription filter</Button>}
          </>
        }
      >
        {jobs.error && <Alert>{jobs.error}</Alert>}
        <Table
          rows={jobs.data?.data ?? []}
          empty="No jobs match."
          columns={[
            { header: 'Customer', cell: (j) => <Link className="text-indigo-700 hover:underline" to={`/subscriptions/${j.subscriptionId}`}>{j.subscription.customer?.fullName ?? 'View'}</Link> },
            { header: 'Service', cell: (j) => `${j.subscription.serviceNameSnapshot} (#${j.attemptNumber})` },
            { header: 'Address', cell: (j) => (j.subscription.address ? `${j.subscription.address.line1}, ${j.subscription.address.city}` : '–') },
            { header: 'Status', cell: (j) => <StatusBadge status={j.status} /> },
            { header: 'Engineer', cell: (j) => j.assignedEngineer?.fullName ?? <span className="text-slate-400">Unassigned</span> },
            { header: 'When', cell: (j) => (j.scheduledAt ? formatDate(j.scheduledAt, true) : `Preferred: ${formatDate(j.preferredDate)}`) },
            {
              header: '',
              cell: (j) =>
                j.status === 'PENDING' || j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS' ? (
                  <Button variant="ghost" onClick={() => setSelected(j)}>Manage</Button>
                ) : j.failureReason ? <span className="text-xs text-rose-700">{j.failureReason}</span> : null,
            },
          ]}
        />
        {jobs.data && <Pager page={page} pageSize={PAGE_SIZE} total={jobs.data.meta.total} onPage={setPage} />}
      </Card>

      {selected && (
        <div className="mt-4">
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
  const canAssign = job.status === 'PENDING' || job.status === 'ASSIGNED';

  const assign = async () => {
    const ok = await run(() =>
      api.post(`/installation-jobs/${job.id}/assign`, { engineerId, version: job.version, scheduledAt: new Date(when).toISOString() }),
    );
    if (ok !== undefined) await onDone();
  };
  const cancel = async () => {
    if (!window.confirm('Cancel this installation job?')) return;
    const ok = await run(() => api.post(`/installation-jobs/${job.id}/cancel`, { version: job.version, reason }));
    if (ok !== undefined) await onDone();
  };

  return (
    <Card title={`Job #${job.attemptNumber} – ${job.subscription.customer?.fullName ?? ''}`} actions={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid gap-6 md:grid-cols-2">
        {canAssign ? (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">{job.assignedEngineerId ? 'Reassign' : 'Assign'}</h3>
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
          <p className="text-sm text-slate-600">The engineer has started this job; it can no longer be reassigned.</p>
        )}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Cancel job</h3>
          <input className="input" placeholder="Reason (3+ characters)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void cancel()}>Cancel job</Button>
          <p className="text-xs text-slate-500">A new attempt can then be created from the subscription page.</p>
        </div>
      </div>
    </Card>
  );
}
