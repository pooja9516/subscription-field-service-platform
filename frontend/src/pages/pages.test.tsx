import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { ReactNode } from 'react';
import { AuthProvider } from '../auth/AuthContext';
import type { OverrideRequest, Profile, Subscription } from '../api/types';
import { SubscriptionDetailPage } from './SubscriptionDetailPage';
import { OverridesPage } from './office/OverridesPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function signIn(profile: Partial<Profile> & Pick<Profile, 'id' | 'role'>) {
  const full: Profile = { email: 'x@example.com', fullName: 'Signed In', phone: null, branchId: null, isActive: true, branch: null, customer: null, ...profile };
  localStorage.setItem('fs.session', JSON.stringify({ token: 'test-token', expiresAt: Date.now() + 600_000, profile: full }));
}

function renderAt(path: string, route: string, element: ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Routes><Route path={route} element={element} /></Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Subscription page: paying', () => {
  const subscription: Subscription = {
    id: 'sub-1', customerId: 'c1', addressId: 'a1', status: 'PENDING', planNameSnapshot: 'Annual', serviceNameSnapshot: 'Fiber',
    priceMinorSnapshot: 600_000, currencySnapshot: 'INR', durationMonthsSnapshot: 12, activationType: null, activatedAt: null,
    startDate: null, endDate: null, cancelledAt: null, createdAt: '2026-12-01T00:00:00.000Z',
    invoice: { id: 'inv-1', number: 7, amountMinor: 600_000, currency: 'INR', status: 'OPEN', paidAt: null },
    customer: { id: 'c1', fullName: 'Asha Rao', branchId: 'b1' }, installationJobs: [],
  };

  it('re-uses the Idempotency-Key when retrying after a network error, and uses a new one for the next attempt', async () => {
    signIn({ id: 'u-customer', role: 'CUSTOMER', customer: { id: 'c1', branchId: 'b1' } });
    const keys: string[] = [];
    let checkoutCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/subscriptions/sub-1')) return json(200, { data: subscription });
      if (url.endsWith('/invoices/inv-1')) return json(200, { data: { ...subscription.invoice, displayNumber: 'INV-000007', subscriptionId: 'sub-1', payments: [] } });
      if (url.endsWith('/invoices/inv-1/payments')) {
        keys.push((init?.headers as Record<string, string>)['Idempotency-Key']!);
        checkoutCalls += 1;
        if (checkoutCalls === 1) throw new TypeError('Failed to fetch'); // response lost
        return json(201, { data: { payment: { id: `p${checkoutCalls}` }, checkoutUrl: 'https://pay.example/checkout' } });
      }
      return json(404, { error: { code: 'NOT_FOUND', message: url } });
    }));

    renderAt('/subscriptions/sub-1', '/subscriptions/:id', <SubscriptionDetailPage />);
    const pay = await screen.findByRole('button', { name: 'Pay now' });

    await userEvent.click(pay);
    expect(await screen.findByText(/Cannot reach the server/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Pay now' }));
    await screen.findByText(/Payment started/);
    await userEvent.click(screen.getByRole('button', { name: 'Pay now' }));
    await waitFor(() => expect(keys).toHaveLength(3));

    expect(keys[0]).toMatch(/^pay-/);
    expect(keys[1]).toBe(keys[0]); // retry of the SAME attempt: server can de-duplicate
    expect(keys[2]).not.toBe(keys[1]); // a new attempt after an answer
  });
});

describe('Overrides page: four-eyes rule in the UI', () => {
  const request = (id: string, requestedById: string): OverrideRequest => ({
    id, subscriptionId: `sub-${id}`, status: 'PENDING', reason: 'Customer is a hospital, needs service now', requestedAt: '2026-12-01T10:00:00.000Z',
    decidedAt: null, decisionNote: null, requestedBy: { id: requestedById, fullName: `User ${requestedById}`, role: 'SUPER_ADMIN' }, decidedBy: null,
    subscription: { id: `sub-${id}`, status: 'PENDING', serviceNameSnapshot: 'Fiber', planNameSnapshot: 'Annual', customer: { id: 'c1', fullName: `Customer ${id}` } },
    conditions: { paymentReceived: true, installationCompleted: false },
  });

  function serve() {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { data: [request('r1', 'someone-else'), request('r2', 'me')], meta: { page: 1, pageSize: 20, total: 2 } })));
  }

  it('a Super Admin can decide on requests by others, but not on their own', async () => {
    signIn({ id: 'me', role: 'SUPER_ADMIN' });
    serve();
    renderAt('/overrides', '/overrides', <OverridesPage />);

    await screen.findByText('Customer r1 – Fiber');
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(screen.getByText(/Your own request: another Super Admin must decide/)).toBeTruthy();
    expect(screen.getAllByText('Installation not completed')).toHaveLength(2);
  });

  it('a Branch Admin sees requests but has no decision buttons', async () => {
    signIn({ id: 'ba', role: 'BRANCH_ADMIN', branchId: 'b1' });
    serve();
    renderAt('/overrides', '/overrides', <OverridesPage />);

    await screen.findByText('Customer r1 – Fiber');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });
});
