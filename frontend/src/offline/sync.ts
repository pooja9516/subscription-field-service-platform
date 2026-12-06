import { ApiError, api } from '../api/client';
import type { InstallationJob, SyncResponse } from '../api/types';
import { mergeServerJobs, planResults, toSyncPayload } from './outbox';
import type { OfflineStore } from './store';

/** Server limit per call (MAX_SYNC_BATCH in the backend). */
export const SYNC_BATCH_SIZE = 50;

export interface SyncReport {
  ok: boolean;
  offline: boolean;
  sent: number;
  applied: number;
  issues: number;
  deferred: number;
  activated: number;
  error?: string;
}

export type SyncTransport = (updates: unknown[]) => Promise<SyncResponse>;

export const httpTransport: SyncTransport = (updates) => api.post<SyncResponse>('/sync/installation-updates', { updates });

const label = (jobs: InstallationJob[]) => (jobId: string) => {
  const job = jobs.find((j) => j.id === jobId);
  return job ? `${job.subscription.serviceNameSnapshot} – ${job.subscription.customer?.fullName ?? 'customer'}` : jobId.slice(0, 8);
};

/**
 * Sends the outbox in order (batches of 50), applies the per-item answers and
 * refreshes the job cache from the server. Safe to call at any time:
 *  - offline / network error: nothing is lost, the outbox stays as it is;
 *  - response lost after the server applied it: the next call re-sends the same
 *    keys and gets the stored answers back (idempotent on the server).
 * An empty outbox still calls the server, which returns the current jobs (pull).
 */
export async function syncNow(engineerId: string, store: OfflineStore, transport: SyncTransport = httpTransport): Promise<SyncReport> {
  const report: SyncReport = { ok: true, offline: false, sent: 0, applied: 0, issues: 0, deferred: 0, activated: 0 };
  const knownJobs = await store.getJobs(engineerId);
  let serverJobs: InstallationJob[] | null = null;
  const deferredKeys = new Set<string>();

  try {
    // Loop over batches; stop when nothing new can be sent (only deferred items left).
    for (;;) {
      const outbox = (await store.getOutbox(engineerId)).filter((i) => !deferredKeys.has(i.idempotencyKey));
      const batch = outbox.slice(0, SYNC_BATCH_SIZE);
      const response = await transport(batch.map(toSyncPayload));
      serverJobs = response.jobs;

      const plan = planResults(batch, response.results, label([...knownJobs, ...response.jobs]));
      await store.removeFromOutbox(plan.remove);
      await store.addIssues(engineerId, plan.issues);
      plan.keep.forEach((k) => deferredKeys.add(k));

      report.sent += batch.length;
      report.applied += response.results.filter((r) => r.outcome === 'APPLIED').length;
      report.issues += plan.issues.length;
      report.activated += plan.activated;
      if (outbox.length <= SYNC_BATCH_SIZE) break;
    }
    report.deferred = deferredKeys.size;
  } catch (err) {
    report.ok = false;
    if (err instanceof ApiError && err.isNetworkError) report.offline = true;
    report.error = err instanceof Error ? err.message : 'Sync failed';
  }

  if (serverJobs) {
    const remaining = await store.getOutbox(engineerId);
    await store.replaceJobs(engineerId, mergeServerJobs(serverJobs, remaining));
    await store.setMeta(`lastSync:${engineerId}`, new Date().toISOString());
  }
  return report;
}
