import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { InstallationJob } from '../api/types';
import type { OutboxItem, SyncIssue } from './outbox';

/**
 * IndexedDB persistence for the engineer app (assumption A12). Survives reloads,
 * closed tabs and dead batteries, unlike memory or sessionStorage, and holds
 * structured data unlike localStorage. Everything is keyed by engineer, so two
 * engineers sharing a device never see or send each other's updates.
 */
interface OfflineDb extends DBSchema {
  jobs: { key: [string, string]; value: { engineerId: string; id: string; job: InstallationJob }; indexes: { byEngineer: string } };
  outbox: { key: string; value: OutboxItem; indexes: { byEngineer: string } };
  issues: { key: string; value: SyncIssue & { engineerId: string } };
  meta: { key: string; value: { key: string; value: string } };
}

export const DB_NAME = 'field-service-offline';

let dbPromise: Promise<IDBPDatabase<OfflineDb>> | null = null;

function db(): Promise<IDBPDatabase<OfflineDb>> {
  dbPromise ??= openDB<OfflineDb>(DB_NAME, 1, {
    upgrade(database) {
      database.createObjectStore('jobs', { keyPath: ['engineerId', 'id'] }).createIndex('byEngineer', 'engineerId');
      database.createObjectStore('outbox', { keyPath: 'idempotencyKey' }).createIndex('byEngineer', 'engineerId');
      database.createObjectStore('issues', { keyPath: 'idempotencyKey' });
      database.createObjectStore('meta', { keyPath: 'key' });
    },
  });
  return dbPromise;
}

/** Test helper: forget the open connection (used with fake-indexeddb). */
export function resetDbConnectionForTests(): void {
  dbPromise = null;
}

export const offlineStore = {
  async getJobs(engineerId: string): Promise<InstallationJob[]> {
    const rows = await (await db()).getAllFromIndex('jobs', 'byEngineer', engineerId);
    return rows.map((r) => r.job);
  },

  async replaceJobs(engineerId: string, jobs: InstallationJob[]): Promise<void> {
    const tx = (await db()).transaction('jobs', 'readwrite');
    for (const key of await tx.store.index('byEngineer').getAllKeys(engineerId)) await tx.store.delete(key);
    for (const job of jobs) await tx.store.put({ engineerId, id: job.id, job });
    await tx.done;
  },

  async getOutbox(engineerId: string): Promise<OutboxItem[]> {
    const items = await (await db()).getAllFromIndex('outbox', 'byEngineer', engineerId);
    return items.sort((a, b) => a.seq - b.seq);
  },

  /** Queues an update and saves the optimistic job state in ONE transaction. */
  async enqueue(item: OutboxItem, optimisticJob: InstallationJob): Promise<void> {
    const tx = (await db()).transaction(['outbox', 'jobs'], 'readwrite');
    await tx.objectStore('outbox').add(item);
    await tx.objectStore('jobs').put({ engineerId: item.engineerId, id: optimisticJob.id, job: optimisticJob });
    await tx.done;
  },

  async removeFromOutbox(keys: string[]): Promise<void> {
    const tx = (await db()).transaction('outbox', 'readwrite');
    for (const key of keys) await tx.store.delete(key);
    await tx.done;
  },

  async addIssues(engineerId: string, issues: SyncIssue[]): Promise<void> {
    const tx = (await db()).transaction('issues', 'readwrite');
    for (const issue of issues) await tx.store.put({ ...issue, engineerId });
    await tx.done;
  },

  async getIssues(engineerId: string): Promise<SyncIssue[]> {
    const all = await (await db()).getAll('issues');
    return all.filter((i) => i.engineerId === engineerId).sort((a, b) => b.at.localeCompare(a.at));
  },

  async dismissIssue(idempotencyKey: string): Promise<void> {
    await (await db()).delete('issues', idempotencyKey);
  },

  /** Monotonic local sequence number for outbox ordering. */
  async nextSeq(): Promise<number> {
    const database = await db();
    const tx = database.transaction('meta', 'readwrite');
    const current = Number((await tx.store.get('seq'))?.value ?? '0') + 1;
    await tx.store.put({ key: 'seq', value: String(current) });
    await tx.done;
    return current;
  },

  async getMeta(key: string): Promise<string | null> {
    return (await (await db()).get('meta', key))?.value ?? null;
  },

  async setMeta(key: string, value: string): Promise<void> {
    await (await db()).put('meta', { key, value });
  },
};

export type OfflineStore = typeof offlineStore;
