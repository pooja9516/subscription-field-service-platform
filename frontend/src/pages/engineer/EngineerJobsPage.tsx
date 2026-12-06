import { useState } from 'react';
import type { EngineerTargetStatus, InstallationJob } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Alert, Button, Card, Empty, PageTitle, StatusBadge, errorMessage, formatDate } from '../../components/ui';
import { allowedActions, type OutboxItem } from '../../offline/outbox';
import { useEngineerOffline } from '../../offline/useEngineerOffline';

const ACTION_LABEL: Record<EngineerTargetStatus, string> = {
  IN_PROGRESS: 'Start job',
  COMPLETED: 'Mark completed',
  FAILED: 'Could not install',
};

/**
 * Field engineer screen. Works with no network: every tap is saved on the
 * device first (IndexedDB outbox) and sent when the connection is back.
 */
export function EngineerJobsPage() {
  const { profile } = useAuth();
  if (!profile) return null;
  return <EngineerJobs engineerId={profile.id} />;
}

export function EngineerJobs({ engineerId }: { engineerId: string }) {
  const { online, jobs, outbox, issues, syncing, lastReport, lastSync, record, sync, dismissIssue } = useEngineerOffline(engineerId);
  const [actionError, setActionError] = useState<string | null>(null);

  const open = jobs.filter((j) => j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS');
  const done = jobs.filter((j) => !(j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS'));
  const pendingFor = (jobId: string) => outbox.filter((o) => o.jobId === jobId);

  const act = async (job: InstallationJob, toStatus: EngineerTargetStatus) => {
    setActionError(null);
    let failureReason: string | undefined;
    if (toStatus === 'FAILED') {
      const answer = window.prompt('Why could the installation not be done?');
      if (!answer?.trim()) return;
      failureReason = answer;
    }
    try {
      await record(job, toStatus, failureReason ? { failureReason } : {});
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  return (
    <>
      <PageTitle
        actions={
          <Button variant="secondary" disabled={!online || syncing} onClick={() => void sync()}>
            {syncing ? 'Syncing…' : 'Sync now'}
          </Button>
        }
      >
        My jobs
      </PageTitle>

      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm" aria-live="polite">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${online ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-800 text-white'}`}>
          <span className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-500' : 'bg-amber-400'}`} /> {online ? 'Online' : 'Offline'}
        </span>
        <span data-testid="outbox-count">
          {outbox.length === 0 ? 'All changes sent' : `${outbox.length} change${outbox.length === 1 ? '' : 's'} waiting to send`}
        </span>
        <span className="text-slate-500">Last sync: {lastSync ? formatDate(lastSync, true) : 'never'}</span>
      </div>

      {!online && <div className="mb-4"><Alert kind="warning">You are offline. Keep working: your changes are saved on this device and will be sent automatically.</Alert></div>}
      {lastReport && !lastReport.ok && !lastReport.offline && <div className="mb-4"><Alert>Sync failed: {lastReport.error}</Alert></div>}
      {lastReport && lastReport.activated > 0 && <div className="mb-4"><Alert kind="success">A subscription was activated by your completed job.</Alert></div>}
      {actionError && <div className="mb-4"><Alert>{actionError}</Alert></div>}

      {issues.length > 0 && (
        <Card title={`Needs your attention (${issues.length})`}>
          <ul className="space-y-2">
            {issues.map((i) => (
              <li key={i.idempotencyKey} className="flex items-start justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 p-2 text-sm">
                <span>
                  <strong>{i.jobLabel}</strong>: your “{ACTION_LABEL[i.toStatus]}” was not applied. <StatusBadge status={i.outcome} />
                  <span className="block text-rose-800">{i.message}</span>
                </span>
                <Button variant="ghost" onClick={() => void dismissIssue(i.idempotencyKey)}>OK</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="mt-4 space-y-3">
        {open.length === 0 && <Empty>No open jobs assigned to you.</Empty>}
        {open.map((job) => <JobCard key={job.id} job={job} pending={pendingFor(job.id)} onAction={act} />)}
      </div>

      {done.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer text-sm font-semibold text-slate-600">Recently finished ({done.length})</summary>
          <div className="mt-3 space-y-3">{done.map((job) => <JobCard key={job.id} job={job} pending={pendingFor(job.id)} onAction={act} />)}</div>
        </details>
      )}
    </>
  );
}

function JobCard({ job, pending, onAction }: { job: InstallationJob; pending: OutboxItem[]; onAction: (job: InstallationJob, to: EngineerTargetStatus) => Promise<void> }) {
  const address = job.subscription.address;
  const customer = job.subscription.customer;
  return (
    <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{customer?.fullName ?? 'Customer'} · {job.subscription.serviceNameSnapshot}</h2>
          <p className="text-sm text-slate-600">{job.subscription.planNameSnapshot} · attempt #{job.attemptNumber}</p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={job.status} />
          {pending.length > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Not sent yet</span>}
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-sm">
        <dt className="text-slate-500">When</dt><dd>{formatDate(job.scheduledAt, true)}</dd>
        {address && (<><dt className="text-slate-500">Where</dt><dd>{address.line1}{address.line2 ? `, ${address.line2}` : ''}, {address.city} {address.postalCode}</dd></>)}
        {customer?.phone && (<><dt className="text-slate-500">Phone</dt><dd><a className="text-indigo-700" href={`tel:${customer.phone}`}>{customer.phone}</a></dd></>)}
        {job.notes && (<><dt className="text-slate-500">Notes</dt><dd>{job.notes}</dd></>)}
        {job.failureReason && (<><dt className="text-slate-500">Failure</dt><dd className="text-rose-700">{job.failureReason}</dd></>)}
      </dl>
      {allowedActions(job.status).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {allowedActions(job.status).map((to) => (
            <Button key={to} variant={to === 'FAILED' ? 'danger' : 'primary'} className="min-h-11" onClick={() => void onAction(job, to)}>
              {ACTION_LABEL[to]}
            </Button>
          ))}
        </div>
      )}
    </article>
  );
}
