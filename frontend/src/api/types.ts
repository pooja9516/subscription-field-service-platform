/** Response types for the parts of the API the UI uses (see docs/openapi.json). */

export type Role = 'SUPER_ADMIN' | 'BRANCH_ADMIN' | 'FIELD_ENGINEER' | 'CUSTOMER';
export type SubscriptionStatus = 'PENDING' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
export type InvoiceStatus = 'OPEN' | 'PAID' | 'VOID';
export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'AMOUNT_MISMATCH';
export type JobStatus = 'PENDING' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type EngineerTargetStatus = 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export interface Page<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}

export interface User {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: Role;
  branchId: string | null;
  isActive: boolean;
}

export interface Profile extends User {
  branch: { id: string; code: string; name: string } | null;
  customer: { id: string; branchId: string } | null;
}

export interface AuthResult {
  accessToken: string;
  expiresIn: number;
  user: User;
}

export interface Branch { id: string; code: string; name: string; isActive?: boolean }

export interface Service { id: string; code: string; name: string; description: string | null; isActive: boolean }

export interface Plan {
  id: string;
  serviceId: string;
  code: string;
  name: string;
  priceMinor: number;
  currency: string;
  durationMonths: number;
  terms: string;
  isActive: boolean;
  service: { id: string; code: string; name: string; isActive: boolean };
}

export interface Customer { id: string; branchId: string; userId: string | null; fullName: string; email: string | null; phone: string | null }

export interface Address {
  id: string;
  customerId: string;
  label: string | null;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  archivedAt: string | null;
}

export interface JobSummary {
  id: string;
  attemptNumber: number;
  status: JobStatus;
  version: number;
  preferredDate: string | null;
  scheduledAt: string | null;
  assignedEngineerId: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
}

export interface Subscription {
  id: string;
  customerId: string;
  addressId: string;
  status: SubscriptionStatus;
  planNameSnapshot: string;
  serviceNameSnapshot: string;
  priceMinorSnapshot: number;
  currencySnapshot: string;
  durationMonthsSnapshot: number;
  activationType: 'AUTOMATIC' | 'OVERRIDE' | null;
  activatedAt: string | null;
  startDate: string | null;
  endDate: string | null;
  cancelledAt: string | null;
  createdAt: string;
  invoice: { id: string; number: number; amountMinor: number; currency: string; status: InvoiceStatus; paidAt: string | null } | null;
  // Detail view only:
  termsSnapshot?: string;
  cancellationReason?: string | null;
  customer?: { id: string; fullName: string; branchId: string };
  address?: Address;
  installationJobs?: JobSummary[];
}

export interface Payment {
  id: string;
  invoiceId: string;
  provider: string;
  providerPaymentId: string;
  status: PaymentStatus;
  amountMinor: number;
  currency: string;
  reportedAmountMinor: number | null;
  failureReason: string | null;
  refundRequired: boolean;
  refundReason: string | null;
  succeededAt: string | null;
  createdAt: string;
}

export interface Invoice {
  id: string;
  number: number;
  displayNumber: string;
  subscriptionId: string;
  amountMinor: number;
  currency: string;
  status: InvoiceStatus;
  paidAt: string | null;
  payments?: Payment[];
}

export interface InstallationUpdate {
  id: string;
  idempotencyKey: string;
  toStatus: EngineerTargetStatus;
  baseVersion: number;
  outcome: 'APPLIED' | 'CONFLICT' | 'REJECTED';
  outcomeReason: string | null;
  resultingVersion: number | null;
  clientRecordedAt: string;
  receivedAt: string;
}

export interface InstallationJob {
  id: string;
  subscriptionId: string;
  attemptNumber: number;
  status: JobStatus;
  version: number;
  preferredDate: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  assignedEngineerId: string | null;
  failureReason: string | null;
  cancellationReason: string | null;
  notes: string | null;
  assignedEngineer: { id?: string; fullName: string; phone?: string | null } | null;
  subscription: {
    id: string;
    status?: SubscriptionStatus;
    serviceNameSnapshot: string;
    planNameSnapshot: string;
    customer?: { id: string; fullName: string; phone: string | null; branchId: string };
    address?: Pick<Address, 'id' | 'label' | 'line1' | 'line2' | 'city' | 'state' | 'postalCode' | 'country'>;
  };
  updates?: InstallationUpdate[];
}

export type SyncOutcome = 'APPLIED' | 'CONFLICT' | 'REJECTED' | 'DEFERRED';

export interface SyncItemResult {
  idempotencyKey: string;
  jobId: string;
  outcome: SyncOutcome;
  reason: string | null;
  message: string | null;
  replayed: boolean;
  retry: boolean;
  job: { id: string; status: JobStatus; version: number } | null;
  activated: boolean;
}

export interface SyncResponse {
  serverTime: string;
  summary: Partial<Record<SyncOutcome, number>>;
  results: SyncItemResult[];
  jobs: InstallationJob[];
}

export interface OverrideRequest {
  id: string;
  subscriptionId: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string;
  requestedAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  requestedBy: { id: string; fullName: string; role: Role };
  decidedBy: { id: string; fullName: string; role: Role } | null;
  subscription: { id: string; status: SubscriptionStatus; serviceNameSnapshot: string; planNameSnapshot: string; customer: { id: string; fullName: string } };
  conditions: { paymentReceived: boolean; installationCompleted: boolean };
}

export interface AuditLog {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  branchId: string | null;
  metadata: unknown;
  requestId: string | null;
  createdAt: string;
  actor: { id: string; fullName: string; role: Role | null } | null;
}
