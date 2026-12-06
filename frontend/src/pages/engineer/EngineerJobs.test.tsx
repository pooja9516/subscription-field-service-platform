import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import { offlineStore, resetDbConnectionForTests } from '../../offline/store';
import { ENGINEER, FakeSyncServer, makeJob } from '../../test/fixtures';
import { ApiError } from '../../api/client';
import { EngineerJobs } from './EngineerJobsPage';

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

/** Routes the app's real fetch calls for /sync/installation-updates to the fake server. */
function serveWith(server: FakeSyncServer) {
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    try {
      const { updates } = JSON.parse(String(init?.body)) as { updates: Array<Record<string, unknown>> };
      const data = server.handle(updates, () => new ApiError(0, 'NETWORK_ERROR', 'offline'));
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch {
      throw new TypeError('Failed to fetch');
    }
  });
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetDbConnectionForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setOnline(true);
});

describe('Engineer jobs screen', () => {
  it('offline: a tap is saved on the device, shown as "not sent yet", and nothing is sent', async () => {
    setOnline(false);
    const job = makeJob();
    await offlineStore.replaceJobs(ENGINEER, [job]);
    const fetchFn = serveWith(new FakeSyncServer([job]));

    render(<EngineerJobs engineerId={ENGINEER} />);
    expect(await screen.findByText(/You are offline/)).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Start job' }));

    await waitFor(() => expect(screen.getByTestId('outbox-count').textContent).toBe('1 change waiting to send'));
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.getByText('IN PROGRESS')).toBeTruthy(); // optimistic status
    expect(screen.getByRole('button', { name: 'Mark completed' })).toBeTruthy();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await offlineStore.getOutbox(ENGINEER)).toHaveLength(1);
  });

  it('coming back online flushes the outbox automatically', async () => {
    setOnline(false);
    const job = makeJob();
    await offlineStore.replaceJobs(ENGINEER, [job]);
    const server = new FakeSyncServer([job]);
    const fetchFn = serveWith(server);

    render(<EngineerJobs engineerId={ENGINEER} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(screen.getByTestId('outbox-count').textContent).toBe('1 change waiting to send'));

    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(screen.getByTestId('outbox-count').textContent).toBe('All changes sent'));
    expect(fetchFn).toHaveBeenCalled();
    expect(server.jobs.get(job.id)).toMatchObject({ status: 'IN_PROGRESS', version: 2 });
    expect(screen.queryByText('Not sent yet')).toBeNull();
  });

  it('shows a conflict to the engineer when the office changed the job', async () => {
    setOnline(false);
    const job = makeJob();
    await offlineStore.replaceJobs(ENGINEER, [job]);
    const server = new FakeSyncServer([job]);
    serveWith(server);

    render(<EngineerJobs engineerId={ENGINEER} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(screen.getByTestId('outbox-count').textContent).toBe('1 change waiting to send'));

    server.jobs.set(job.id, { ...job, status: 'CANCELLED', version: 2 }); // office cancels meanwhile
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    expect(await screen.findByText(/Needs your attention \(1\)/)).toBeTruthy();
    expect(screen.getByText('Job changed since')).toBeTruthy();
    expect(screen.getByText('No open jobs assigned to you.')).toBeTruthy();
  });
});
