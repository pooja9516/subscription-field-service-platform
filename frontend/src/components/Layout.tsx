import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import type { Role } from '../api/types';

interface NavItem { to: string; label: string; roles: Role[] }

const NAV: NavItem[] = [
  { to: '/subscriptions', label: 'Subscriptions', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN', 'CUSTOMER'] },
  { to: '/buy', label: 'Buy a plan', roles: ['CUSTOMER'] },
  { to: '/my-details', label: 'My details', roles: ['CUSTOMER'] },
  { to: '/jobs', label: 'Installation jobs', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/engineer', label: 'My jobs', roles: ['FIELD_ENGINEER'] },
  { to: '/payments', label: 'Payments', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/overrides', label: 'Overrides', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/customers', label: 'Customers', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/staff', label: 'Staff', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/catalog', label: 'Branches & catalogue', roles: ['SUPER_ADMIN'] },
  { to: '/audit', label: 'Audit log', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/account', label: 'Account', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN', 'FIELD_ENGINEER', 'CUSTOMER'] },
];

const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin',
  BRANCH_ADMIN: 'Branch Admin',
  FIELD_ENGINEER: 'Field Engineer',
  CUSTOMER: 'Customer',
};

/** Navigation shows only what the role can use; the API enforces it regardless. */
export function Layout() {
  const { profile, logout } = useAuth();
  const [open, setOpen] = useState(false);
  if (!profile) return null;
  const items = NAV.filter((n) => n.roles.includes(profile.role));

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <span className="font-semibold text-indigo-700">Field Service</span>
          <button className="rounded-md border px-2 py-1 text-sm md:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Menu">
            Menu
          </button>
          <div className="hidden items-center gap-3 text-sm md:flex">
            <span className="text-slate-600">
              {profile.fullName} · {ROLE_LABEL[profile.role]}
              {profile.branch ? ` · ${profile.branch.name}` : ''}
            </span>
            <button className="text-indigo-700 hover:underline" onClick={logout}>Sign out</button>
          </div>
        </div>
        <nav className={`mx-auto max-w-6xl px-4 pb-2 ${open ? 'block' : 'hidden'} md:block`}>
          <ul className="flex flex-col gap-1 md:flex-row md:flex-wrap">
            {items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) => `block rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-indigo-50 font-semibold text-indigo-700' : 'text-slate-700 hover:bg-slate-100'}`}
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
            <li className="md:hidden">
              <button className="px-3 py-1.5 text-sm text-indigo-700" onClick={logout}>Sign out ({profile.fullName})</button>
            </li>
          </ul>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
