import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { ReactNode } from 'react';
import { AuthProvider } from '../auth/AuthContext';
import type { Address, Plan, Profile } from '../api/types';
import { changedFields } from '../components/ui';
import { CatalogPage } from './office/CatalogPage';
import { AddressManager } from './customer/CustomerPages';
import { AccountPage } from './AccountPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const page = (data: unknown[]) => json(200, { data, meta: { page: 1, pageSize: 100, total: data.length } });

interface Call { method: string; url: string; body: unknown }

/** Stubs fetch with a route table and records every non-GET request. */
function serve(routes: (method: string, url: string) => Response | undefined): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
    return routes(method, url) ?? json(404, { error: { code: 'NOT_FOUND', message: `${method} ${url}` } });
  }));
  return calls;
}

function signIn(profile: Partial<Profile> & Pick<Profile, 'id' | 'role'>) {
  const full: Profile = { email: 'me@example.com', fullName: 'Signed In', phone: null, branchId: null, isActive: true, branch: null, customer: null, ...profile };
  localStorage.setItem('fs.session', JSON.stringify({ token: 'test-token', expiresAt: Date.now() + 600_000, profile: full }));
}

const renderPage = (element: ReactNode) => render(<MemoryRouter><AuthProvider>{element}</AuthProvider></MemoryRouter>);

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('changedFields', () => {
  it('returns only changed fields, trimmed, and turns a cleared field into null', () => {
    const before = { label: 'Home', line1: '12 MG Road', line2: 'Flat 4' };
    expect(changedFields(before, { label: ' Office ', line1: '12 MG Road', line2: '' })).toEqual({ label: 'Office', line2: null });
    expect(changedFields(before, { ...before })).toEqual({});
  });
});

describe('Catalogue: editing a plan', () => {
  const plan: Plan = {
    id: 'p1', serviceId: 's1', code: 'FIB-12', name: 'Annual', priceMinor: 600_000, currency: 'INR', durationMonths: 12,
    terms: 'Twelve months of fibre internet.', isActive: true, service: { id: 's1', code: 'FIB', name: 'Fibre', isActive: true },
  };

  it('sends only the new price in paise, and explains that existing subscriptions keep their price', async () => {
    signIn({ id: 'sa', role: 'SUPER_ADMIN' });
    const calls = serve((method, url) => {
      if (url.includes('/branches') || url.includes('/services')) return page([]);
      if (method === 'GET' && url.includes('/plans')) return page([plan]);
      if (method === 'PATCH' && url.endsWith('/plans/p1')) return json(200, { data: { ...plan, priceMinor: 650_000 } });
      return undefined;
    });
    renderPage(<CatalogPage />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByText(/Existing subscriptions keep the price and terms/)).toBeTruthy();
    const price = screen.getAllByLabelText('Price (₹)')[0]!;
    await userEvent.clear(price);
    await userEvent.type(price, '6500');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/v1/plans/p1', body: { priceMinor: 650_000 } });
  });
});

describe('Addresses: editing', () => {
  const address: Address = {
    id: 'a1', customerId: 'c1', label: 'Home', line1: '12 MG Road', line2: 'Flat 4', city: 'Bengaluru',
    state: 'Karnataka', postalCode: '560001', country: 'IN', archivedAt: null,
  };

  it('sends only the changed fields, with a cleared optional field as null', async () => {
    signIn({ id: 'u1', role: 'CUSTOMER', customer: { id: 'c1', branchId: 'b1' } });
    const calls = serve((method) => (method === 'GET' ? page([address]) : json(200, { data: address })));
    renderPage(<AddressManager customerId="c1" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const label = screen.getByLabelText('Label (optional, e.g. Home)');
    await userEvent.clear(label);
    await userEvent.type(label, 'Parents');
    await userEvent.clear(screen.getByLabelText('Address line 2 (optional)'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/v1/customers/c1/addresses/a1', body: { label: 'Parents', line2: null } });
  });

  it('shows the server message when the address is already used by a subscription', async () => {
    signIn({ id: 'u1', role: 'CUSTOMER', customer: { id: 'c1', branchId: 'b1' } });
    const message = 'This address is used by a subscription; add a new address instead of changing its location';
    serve((method) => (method === 'GET' ? page([address]) : json(409, { error: { code: 'CONFLICT', message } })));
    renderPage(<AddressManager customerId="c1" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const city = screen.getByLabelText('City');
    await userEvent.clear(city);
    await userEvent.type(city, 'Mysuru');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(message)).toBeTruthy();
  });
});

describe('Account: changing the password', () => {
  it('does not call the API when the two new passwords differ', async () => {
    signIn({ id: 'u1', role: 'FIELD_ENGINEER' });
    const calls = serve(() => undefined);
    renderPage(<AccountPage />);

    await userEvent.type(screen.getByLabelText('Current password'), 'old-pass-1');
    await userEvent.type(screen.getByLabelText(/^New password/), 'new-pass-1');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'new-pass-2');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('does not match the new password')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('sends the current and new password and confirms success', async () => {
    signIn({ id: 'u1', role: 'FIELD_ENGINEER' });
    const calls = serve((method, url) => (method === 'POST' && url.endsWith('/auth/change-password') ? new Response(null, { status: 204 }) : undefined));
    renderPage(<AccountPage />);

    await userEvent.type(screen.getByLabelText('Current password'), 'old-pass-1');
    await userEvent.type(screen.getByLabelText(/^New password/), 'new-pass-1');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'new-pass-1');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText(/Password changed/)).toBeTruthy();
    expect(calls).toEqual([{ method: 'POST', url: '/api/v1/auth/change-password', body: { currentPassword: 'old-pass-1', newPassword: 'new-pass-1' } }]);
  });
});
