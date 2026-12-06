import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth/AuthContext';
import type { Role } from './api/types';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { SubscriptionsPage } from './pages/SubscriptionsPage';
import { SubscriptionDetailPage } from './pages/SubscriptionDetailPage';
import { BuyPlanPage, MyDetailsPage } from './pages/customer/CustomerPages';
import { AccountPage } from './pages/AccountPage';
import { JobsPage } from './pages/office/JobsPage';
import { PaymentsPage } from './pages/office/PaymentsPage';
import { OverridesPage } from './pages/office/OverridesPage';
import { CustomerDetailPage, CustomersPage } from './pages/office/CustomersPage';
import { StaffPage } from './pages/office/StaffPage';
import { CatalogPage } from './pages/office/CatalogPage';
import { AuditPage } from './pages/office/AuditPage';
import { EngineerJobsPage } from './pages/engineer/EngineerJobsPage';

const OFFICE: Role[] = ['SUPER_ADMIN', 'BRANCH_ADMIN'];

export function homeFor(role: Role): string {
  if (role === 'FIELD_ENGINEER') return '/engineer';
  if (role === 'CUSTOMER') return '/subscriptions';
  return '/jobs';
}

/** UI guard only: hides screens a role cannot use. The API enforces every rule itself. */
function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { profile } = useAuth();
  if (!profile) return <Navigate to="/login" replace />;
  if (!roles.includes(profile.role)) return <Navigate to={homeFor(profile.role)} replace />;
  return <>{children}</>;
}

export function App() {
  const { profile } = useAuth();

  if (!profile) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  const guard = (roles: Role[], el: ReactNode) => <RequireRole roles={roles}>{el}</RequireRole>;

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/subscriptions" element={guard([...OFFICE, 'CUSTOMER'], <SubscriptionsPage />)} />
        <Route path="/subscriptions/:id" element={guard([...OFFICE, 'CUSTOMER'], <SubscriptionDetailPage />)} />
        <Route path="/buy" element={guard(['CUSTOMER'], <BuyPlanPage />)} />
        <Route path="/my-details" element={guard(['CUSTOMER'], <MyDetailsPage />)} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/jobs" element={guard(OFFICE, <JobsPage />)} />
        <Route path="/payments" element={guard(OFFICE, <PaymentsPage />)} />
        <Route path="/overrides" element={guard(OFFICE, <OverridesPage />)} />
        <Route path="/customers" element={guard(OFFICE, <CustomersPage />)} />
        <Route path="/customers/:customerId" element={guard(OFFICE, <CustomerDetailPage />)} />
        <Route path="/staff" element={guard(OFFICE, <StaffPage />)} />
        <Route path="/catalog" element={guard(['SUPER_ADMIN'], <CatalogPage />)} />
        <Route path="/audit" element={guard(OFFICE, <AuditPage />)} />
        <Route path="/engineer" element={guard(['FIELD_ENGINEER'], <EngineerJobsPage />)} />
        <Route path="*" element={<Navigate to={homeFor(profile.role)} replace />} />
      </Route>
    </Routes>
  );
}
