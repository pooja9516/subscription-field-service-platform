import { useState, type ReactNode } from 'react';
import type { EngineerTargetStatus, InstallationJob } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Empty, PageTitle, StatusBadge, errorMessage, formatDate, useDialog } from '../../components/ui';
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
  const dialog = useDialog();

  const open = jobs.filter((j) => j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS');
  const done = jobs.filter((j) => !(j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS'));
  const pendingFor = (jobId: string) => outbox.filter((o) => o.jobId === jobId);

  const act = async (job: InstallationJob, toStatus: EngineerTargetStatus) => {
    setActionError(null);
    let failureReason: string | undefined;
    if (toStatus === 'FAILED') {
      const answer = await dialog.prompt({ title: 'Why could the installation not be done?', message: 'The office sees this note and can plan a new visit.', inputLabel: 'Reason', confirmLabel: 'Could not install', danger: true, minLength: 1 });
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
            {icons.refresh({ className: `h-4 w-4 ${syncing ? 'animate-spin' : ''}` })}
            {syncing ? 'Syncing…' : 'Sync now'}
          </Button>
        }
        description="Your installation visits. Works offline: changes are sent when you are back online."
      >
        My jobs
      </PageTitle>

      <div className={`mb-4 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border p-4 text-sm shadow-sm ${online ? 'border-slate-200/80 bg-white' : 'border-slate-700 bg-slate-800 text-slate-200'}`} aria-live="polite">
        <span className={`inline-flex items-center gap-2 rounded-full px-2.5 py-1 font-semibold ${online ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20' : 'bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30'}`}>
          {online ? icons.wifi({ className: 'h-4 w-4' }) : icons.wifiOff({ className: 'h-4 w-4' })} {online ? 'Online' : 'Offline'}
        </span>
        <span className="flex items-center gap-2">
          {icons.upload({ className: `h-4 w-4 ${outbox.length ? 'text-amber-500' : 'text-slate-400'}` })}
          <span data-testid="outbox-count" className="font-medium">
            {outbox.length === 0 ? 'All changes sent' : `${outbox.length} change${outbox.length === 1 ? '' : 's'} waiting to send`}
          </span>
        </span>
        <span className={`flex items-center gap-2 ${online ? 'text-slate-500' : 'text-slate-400'}`}>{icons.clock({ className: 'h-4 w-4' })}Last sync: {lastSync ? formatDate(lastSync, true) : 'never'}</span>
        <span className="ml-auto flex gap-2 text-xs">
          <span className={`rounded-lg px-2.5 py-1 font-semibold ${online ? 'bg-indigo-50 text-indigo-700' : 'bg-white/10'}`}>{open.length} open</span>
          <span className={`rounded-lg px-2.5 py-1 font-semibold ${online ? 'bg-slate-100 text-slate-600' : 'bg-white/10'}`}>{done.length} finished</span>
        </span>
      </div>

      {!online && <div className="mb-4"><Alert kind="warning">You are offline. Keep working: your changes are saved on this device and will be sent automatically.</Alert></div>}
      {lastReport && !lastReport.ok && !lastReport.offline && <div className="mb-4"><Alert>Sync failed: {lastReport.error}</Alert></div>}
      {lastReport && lastReport.activated > 0 && <div className="mb-4"><Alert kind="success">A subscription was activated by your completed job.</Alert></div>}
      {actionError && <div className="mb-4"><Alert>{actionError}</Alert></div>}

      {issues.length > 0 && (
        <Card title={`Needs your attention (${issues.length})`}>
          <ul className="space-y-2">
            {issues.map((i) => (
              <li key={i.idempotencyKey} className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm">
                <span className="flex gap-3">
                <span className="mt-0.5 text-rose-500">{icons.alert({ className: 'h-5 w-5' })}</span>
                <span>
                  <strong>{i.jobLabel}</strong>: your “{ACTION_LABEL[i.toStatus]}” was not applied. <StatusBadge status={i.outcome} />
                  <span className="block text-rose-800">{i.message}</span>
                </span>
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
        <details className="mt-8 rounded-2xl border border-slate-200/80 bg-white/60 p-4">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">Recently finished ({done.length})</summary>
          <div className="mt-3 space-y-3">{done.map((job) => <JobCard key={job.id} job={job} pending={pendingFor(job.id)} onAction={act} />)}</div>
        </details>
      )}
    </>
  );
}

function JobCard({ job, pending, onAction }: { job: InstallationJob; pending: OutboxItem[]; onAction: (job: InstallationJob, to: EngineerTargetStatus) => Promise<void> }) {
  const address = job.subscription.address;
  const customer = job.subscription.customer;
  const accent = job.status === 'IN_PROGRESS' ? 'before:bg-indigo-500' : job.status === 'ASSIGNED' ? 'before:bg-sky-500' : job.status === 'COMPLETED' ? 'before:bg-emerald-500' : job.status === 'FAILED' ? 'before:bg-rose-500' : 'before:bg-slate-300';
  const row = (icon: (p: { className?: string }) => ReactNode, label: string, value: ReactNode, extra = '') => (
    <div className="flex gap-3">
      <dt className="mt-0.5 text-slate-400">{icon({ className: 'h-4 w-4' })}<span className="sr-only">{label}</span></dt>
      <dd className={`min-w-0 ${extra}`}>{value}</dd>
    </div>
  );
  return (
    <article className={`relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 pl-6 shadow-sm shadow-slate-200/60 transition before:absolute before:inset-y-0 before:left-0 before:w-1.5 hover:shadow-md ${accent}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold text-slate-900">{customer?.fullName ?? 'Customer'} · {job.subscription.serviceNameSnapshot}</h2>
          <p className="text-sm text-slate-500">{job.subscription.planNameSnapshot} · attempt #{job.attemptNumber}</p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={job.status} />
          {pending.length > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-300/50">{icons.upload({ className: 'h-3 w-3' })}<span>Not sent yet</span></span>}
        </div>
      </div>
      <dl className="mt-4 grid gap-2.5 text-sm text-slate-700 sm:grid-cols-2">
        {row(icons.clock, 'When', formatDate(job.scheduledAt, true))}
        {address && row(icons.details, 'Where', <>{address.line1}{address.line2 ? `, ${address.line2}` : ''}, {address.city} {address.postalCode}</>)}
        {customer?.phone && row(icons.phone, 'Phone', <a className="link" href={`tel:${customer.phone}`}>{customer.phone}</a>)}
        {job.notes && row(icons.note, 'Notes', job.notes)}
        {job.failureReason && row(icons.alert, 'Failure', job.failureReason, 'text-rose-700')}
      </dl>
      {allowedActions(job.status).length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          {allowedActions(job.status).map((to) => (
            <Button key={to} variant={to === 'FAILED' ? 'danger' : 'primary'} className="min-h-11 px-5" onClick={() => void onAction(job, to)}>
              {ACTION_LABEL[to]}
            </Button>
          ))}
        </div>
      )}
    </article>
  );
}
