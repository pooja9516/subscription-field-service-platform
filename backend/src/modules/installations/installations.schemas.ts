import { z } from 'zod';
import { InstallationJobStatus, Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';
import { preferredInstallDateField } from '../subscriptions/subscriptions.schemas';

/** Jobs that still need work. At most one per subscription (partial unique index). */
export const OPEN_JOB_STATUSES: InstallationJobStatus[] = [
  InstallationJobStatus.PENDING,
  InstallationJobStatus.ASSIGNED,
  InstallationJobStatus.IN_PROGRESS,
];

export const jobParams = z.object({ id: z.uuid() });
const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Office: open a new installation attempt (after a failed or cancelled one). */
export const createJobBody = z
  .object({
    subscriptionId: z.uuid(),
    preferredDate: preferredInstallDateField.optional(),
    notes: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();
export type CreateJobInput = z.infer<typeof createJobBody>;

/**
 * Office cancellation. `version` is the job version the office was looking at:
 * if the job changed since (e.g. an engineer update landed), the request gets 409
 * instead of silently overriding something the office has not seen.
 */
export const cancelJobBody = z
  .object({
    version: z.int().min(1),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type CancelJobInput = z.infer<typeof cancelJobBody>;

const MAX_SCHEDULE_DAYS = 180;
const CLOCK_SKEW_MS = 5 * 60_000; // tolerated device clock drift
const MAX_OFFLINE_DAYS = 30; // oldest offline update we still accept

/**
 * Office: assign (or reassign / reschedule) a job. Calling it again on an
 * ASSIGNED job with another engineer or time is how reassignment works.
 */
export const assignJobBody = z
  .object({
    engineerId: z.uuid(),
    version: z.int().min(1),
    scheduledAt: z.iso
      .datetime({ offset: true, error: 'must be an ISO date-time, e.g. 2027-01-10T10:00:00+05:30' })
      .transform((s) => new Date(s))
      .refine((d) => d.getTime() >= Date.now() - CLOCK_SKEW_MS, 'must not be in the past')
      .refine((d) => d.getTime() <= Date.now() + MAX_SCHEDULE_DAYS * 86_400_000, `must be within ${MAX_SCHEDULE_DAYS} days`)
      .optional(),
  })
  .strict();
export type AssignJobInput = z.infer<typeof assignJobBody>;

/** Statuses an engineer can move a job to (DB CHECK updates_engineer_status_chk agrees). */
export const ENGINEER_TARGET_STATUSES = [
  InstallationJobStatus.IN_PROGRESS,
  InstallationJobStatus.COMPLETED,
  InstallationJobStatus.FAILED,
] as const;

/**
 * One engineer status update. Shaped for offline use from day one:
 *  - idempotencyKey: generated on the device when the engineer taps the button;
 *    re-sending it (retry, flaky network, outbox replay) never applies twice.
 *  - baseVersion: the job version the device showed when the update was made.
 *  - clientRecordedAt: when it happened on the device (offline work keeps its real time).
 */
const updateKey = z.string().trim().regex(/^[A-Za-z0-9_-]{8,100}$/, 'must be 8-100 characters: letters, digits, "-" or "_"');

const engineerUpdateFields = {
  idempotencyKey: updateKey,
  /**
   * Key of an earlier update this one builds on (e.g. "complete" depends on
   * "start work"). If that update was not applied, this one is not applied either.
   */
  dependsOnKey: updateKey.optional(),
  baseVersion: z.int().min(1),
  toStatus: z.enum(ENGINEER_TARGET_STATUSES),
  clientRecordedAt: z.iso
    .datetime({ offset: true, error: 'must be an ISO date-time with timezone' })
    .transform((s) => new Date(s))
    .refine((d) => d.getTime() <= Date.now() + CLOCK_SKEW_MS, 'must not be in the future')
    .refine((d) => d.getTime() >= Date.now() - MAX_OFFLINE_DAYS * 86_400_000, `must be within the last ${MAX_OFFLINE_DAYS} days`),
  notes: z.string().trim().min(1).max(2000).optional(),
  failureReason: z.string().trim().min(3).max(500).optional(),
};

/** Cross-field rules shared by the single-update and the batch-sync schemas. */
function checkUpdateRules(
  u: { toStatus: InstallationJobStatus; failureReason?: string | undefined; idempotencyKey: string; dependsOnKey?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (u.toStatus === InstallationJobStatus.FAILED && !u.failureReason) {
    ctx.addIssue({ code: 'custom', path: ['failureReason'], message: 'is required when toStatus is FAILED' });
  }
  if (u.toStatus !== InstallationJobStatus.FAILED && u.failureReason) {
    ctx.addIssue({ code: 'custom', path: ['failureReason'], message: 'is only allowed when toStatus is FAILED' });
  }
  if (u.dependsOnKey && u.dependsOnKey === u.idempotencyKey) {
    ctx.addIssue({ code: 'custom', path: ['dependsOnKey'], message: 'must differ from idempotencyKey' });
  }
}

export const engineerUpdateBody = z.object(engineerUpdateFields).strict().superRefine(checkUpdateRules);
export type EngineerUpdateInput = z.infer<typeof engineerUpdateBody>;

export const MAX_SYNC_BATCH = 50;

/**
 * Offline sync: the engineer device's outbox, oldest first. An empty list is
 * allowed and simply returns the engineer's current jobs (a "pull").
 */
export const syncBody = z
  .object({
    updates: z
      .array(z.object({ jobId: z.uuid(), ...engineerUpdateFields }).strict().superRefine(checkUpdateRules))
      .max(MAX_SYNC_BATCH, `at most ${MAX_SYNC_BATCH} updates per sync; send the rest in the next call`),
  })
  .strict()
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.updates.forEach((u, i) => {
      if (seen.has(u.idempotencyKey)) {
        ctx.addIssue({ code: 'custom', path: ['updates', i, 'idempotencyKey'], message: 'is duplicated in this batch' });
      }
      seen.add(u.idempotencyKey);
    });
  });
export type SyncInput = z.infer<typeof syncBody>;

export const updateSelect = {
  id: true,
  jobId: true,
  engineerId: true,
  idempotencyKey: true,
  dependsOnKey: true,
  baseVersion: true,
  toStatus: true,
  notes: true,
  failureReason: true,
  clientRecordedAt: true,
  receivedAt: true,
  outcome: true,
  outcomeReason: true,
  resultingVersion: true,
} satisfies Prisma.InstallationUpdateSelect;

export const listJobsQuery = paginationQuery
  .extend({
    status: z.enum(InstallationJobStatus).optional(),
    subscriptionId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    assignedEngineerId: z.uuid().optional(),
    branchId: z.uuid().optional(),
    /** true = jobs nobody is assigned to yet (the dispatcher's queue). */
    unassigned: booleanQuery.optional(),
    scheduledFrom: z.iso.date().optional(),
    scheduledTo: z.iso.date().optional(),
  })
  .refine((q) => !(q.scheduledFrom && q.scheduledTo) || q.scheduledFrom <= q.scheduledTo, {
    message: 'scheduledFrom must not be after scheduledTo',
    path: ['scheduledFrom'],
  });
export type ListJobsQuery = z.infer<typeof listJobsQuery>;

const jobCore = {
  id: true,
  subscriptionId: true,
  attemptNumber: true,
  status: true,
  preferredDate: true,
  scheduledAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.InstallationJobSelect;

/**
 * Office and engineer view: everything needed to do the job, including the
 * customer's contact details and address (engineers only ever see their own jobs).
 */
export const jobStaffSelect = {
  ...jobCore,
  version: true,
  assignedEngineerId: true,
  failureReason: true,
  cancellationReason: true,
  notes: true,
  assignedEngineer: { select: { id: true, fullName: true, phone: true } },
  subscription: {
    select: {
      id: true,
      status: true,
      serviceNameSnapshot: true,
      planNameSnapshot: true,
      customer: { select: { id: true, fullName: true, phone: true, branchId: true } },
      address: { select: { id: true, label: true, line1: true, line2: true, city: true, state: true, postalCode: true, country: true } },
    },
  },
} satisfies Prisma.InstallationJobSelect;

/** Detail adds the engineer update history (incl. rejected/conflicting offline updates). */
export const jobStaffDetailSelect = {
  ...jobStaffSelect,
  updates: {
    select: updateSelect,
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.InstallationJobSelect;

/** Customer view: progress only. No internal notes, versions or engineer contact details. */
export const jobCustomerSelect = {
  ...jobCore,
  assignedEngineer: { select: { fullName: true } },
  subscription: { select: { id: true, serviceNameSnapshot: true, planNameSnapshot: true } },
} satisfies Prisma.InstallationJobSelect;
