import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import type { Role } from '../api/types';
import { icons, type IconName } from './icons';

interface NavItem { to: string; label: string; icon: IconName; roles: Role[] }

const NAV: NavItem[] = [
  { to: '/subscriptions', label: 'Subscriptions', icon: 'subscriptions', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN', 'CUSTOMER'] },
  { to: '/buy', label: 'Buy a plan', icon: 'buy', roles: ['CUSTOMER'] },
  { to: '/my-details', label: 'My details', icon: 'details', roles: ['CUSTOMER'] },
  { to: '/jobs', label: 'Installation jobs', icon: 'jobs', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/engineer', label: 'My jobs', icon: 'engineer', roles: ['FIELD_ENGINEER'] },
  { to: '/payments', label: 'Payments', icon: 'payments', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/overrides', label: 'Overrides', icon: 'overrides', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/customers', label: 'Customers', icon: 'customers', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/staff', label: 'Staff', icon: 'staff', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/catalog', label: 'Branches & catalogue', icon: 'catalog', roles: ['SUPER_ADMIN'] },
  { to: '/audit', label: 'Audit log', icon: 'audit', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN'] },
  { to: '/account', label: 'Account', icon: 'account', roles: ['SUPER_ADMIN', 'BRANCH_ADMIN', 'FIELD_ENGINEER', 'CUSTOMER'] },
];

const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin',
  BRANCH_ADMIN: 'Branch Admin',
  FIELD_ENGINEER: 'Field Engineer',
  CUSTOMER: 'Customer',
};

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-900/30">
        {icons.bolt({ className: 'h-5 w-5' })}
      </span>
      <span className="text-base font-semibold tracking-tight text-white">Field Service</span>
    </div>
  );
}

/** Navigation shows only what the role can use; the API enforces it regardless. */
export function Layout() {
  const { profile, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  if (!profile) return null;
  const items = NAV.filter((n) => n.roles.includes(profile.role));
  const current = items.find((n) => pathname === n.to || pathname.startsWith(`${n.to}/`));
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  const sidebar = (
    <div className="flex h-full flex-col bg-slate-900">
      <div className="flex h-16 items-center justify-between px-5">
        <Brand />
        <button className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white md:hidden" onClick={() => setOpen(false)} aria-label="Close menu">
          {icons.close({})}
        </button>
      </div>
      <nav className="flex-1 overflow-y-auto px-3 py-4">
        <p className="px-3 pb-2 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">Menu</p>
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  `group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/40' : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  }`
                }
              >
                {icons[item.icon]({ className: 'h-5 w-5 shrink-0 opacity-90' })}
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="border-t border-white/10 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-sm font-semibold text-indigo-200 ring-1 ring-indigo-400/30">
            {initials(profile.fullName)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-white">{profile.fullName}</span>
            <span className="block truncate text-xs text-slate-400">
              {ROLE_LABEL[profile.role]}{profile.branch ? ` · ${profile.branch.name}` : ''}
            </span>
          </span>
        </div>
        <button
          className="mt-1 flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-300 transition hover:bg-white/5 hover:text-white"
          onClick={logout}
        >
          {icons.logout({ className: 'h-5 w-5' })}
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 md:block">{sidebar}</aside>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85%] shadow-2xl">{sidebar}</aside>
        </div>
      )}

      <div className="md:pl-64">
        {/* Top bar: menu button + brand on mobile, current section + user on desktop */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/85 px-4 backdrop-blur-md sm:px-6 md:h-16 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 md:hidden" onClick={() => setOpen(true)} aria-expanded={open} aria-label="Menu">
              {icons.menu({})}
            </button>
            <span className="flex items-center gap-2 font-semibold text-slate-900 md:hidden">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white">{icons.bolt({ className: 'h-4 w-4' })}</span>
              Field Service
            </span>
            <div className="hidden min-w-0 items-center gap-2 text-sm md:flex">
              <span className="text-slate-400">{ROLE_LABEL[profile.role]}</span>
              {current && (
                <>
                  {icons.chevronRight({ className: 'h-4 w-4 text-slate-300' })}
                  <span className="flex items-center gap-2 truncate font-semibold text-slate-800">
                    {icons[current.icon]({ className: 'h-4 w-4 text-indigo-500' })}
                    {current.label}
                  </span>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <span className="hidden text-sm text-slate-500 lg:inline">{today}</span>
            <span className="hidden h-6 w-px bg-slate-200 lg:block" aria-hidden="true" />
            <NavLink to="/account" className="flex items-center gap-2.5 rounded-full p-0.5 pr-1 transition hover:bg-slate-100 md:pr-3" title="Account">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-xs font-semibold text-white">{initials(profile.fullName)}</span>
              <span className="hidden max-w-40 truncate text-sm font-medium text-slate-700 md:inline">{profile.fullName}</span>
            </NavLink>
          </div>
        </header>

        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div key={pathname} className="anim-rise">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
