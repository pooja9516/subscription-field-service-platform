import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineerTargetStatus, InstallationJob } from '../api/types';
import { applyOptimistic, planUpdate, type OutboxItem, type SyncIssue } from './outbox';
import { offlineStore } from './store';
import { syncNow, type SyncReport } from './sync';

const AUTO_SYNC_MS = 30_000;

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

/**
 * Engineer screen state: cached jobs, pending outbox, sync issues, and actions.
 * Sync runs on load, when the browser comes back online, every 30 s while
 * online, and right after each tap if online. Recording a status change never
 * needs the network.
 */
export function useEngineerOffline(engineerId: string) {
  const online = useOnline();
  const [jobs, setJobs] = useState<InstallationJob[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [issues, setIssues] = useState<SyncIssue[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastReport, setLastReport] = useState<SyncReport | null>(null);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const syncInFlight = useRef(false);

  const reload = useCallback(async () => {
    const [j, o, i, last] = await Promise.all([
      offlineStore.getJobs(engineerId),
      offlineStore.getOutbox(engineerId),
      offlineStore.getIssues(engineerId),
      offlineStore.getMeta(`lastSync:${engineerId}`),
    ]);
    setJobs(j);
    setOutbox(o);
    setIssues(i);
    setLastSync(last);
  }, [engineerId]);

  const sync = useCallback(async () => {
    if (syncInFlight.current) return; // one sync at a time keeps the order
    syncInFlight.current = true;
    setSyncing(true);
    try {
      setLastReport(await syncNow(engineerId, offlineStore));
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
      await reload();
    }
  }, [engineerId, reload]);

  const record = useCallback(
    async (job: InstallationJob, toStatus: EngineerTargetStatus, extra: { notes?: string; failureReason?: string } = {}) => {
      const queued = (await offlineStore.getOutbox(engineerId)).filter((i) => i.jobId === job.id);
      const item = planUpdate(job, queued, { engineerId, toStatus, ...extra, seq: await offlineStore.nextSeq() });
      await offlineStore.enqueue(item, applyOptimistic(job, item));
      await reload();
      if (navigator.onLine) void sync();
    },
    [engineerId, reload, sync],
  );

  const dismissIssue = useCallback(
    async (key: string) => {
      await offlineStore.dismissIssue(key);
      await reload();
    },
    [reload],
  );

  useEffect(() => {
    void reload().then(() => {
      if (navigator.onLine) void sync();
    });
  }, [reload, sync]);

  useEffect(() => {
    if (!online) return;
    void sync(); // back online: flush the outbox
    const timer = setInterval(() => void sync(), AUTO_SYNC_MS);
    return () => clearInterval(timer);
  }, [online, sync]);

  return { online, jobs, outbox, issues, syncing, lastReport, lastSync, record, sync, dismissIssue };
}
