import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

/** Accepts a date (YYYY-MM-DD, start of that UTC day) or a full ISO date-time. */
const instant = z.union([
  z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  z.iso.date().transform((s) => new Date(`${s}T00:00:00.000Z`)),
], { error: 'must be a date (YYYY-MM-DD) or an ISO date-time' });

export const listAuditLogsQuery = paginationQuery
  .extend({
    entityType: z.string().trim().min(1).max(40).optional(),
    entityId: z.string().trim().min(1).max(100).optional(),
    /** Exact action ("payment.succeeded") or a prefix ending in "." ("payment."). */
    action: z.string().trim().regex(/^[a-z_]+(\.[a-z_]*)?$/, 'must look like "entity.verb" or "entity."').optional(),
    actorId: z.uuid().optional(),
    /** true = only system actions (payment provider webhooks). */
    systemOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    branchId: z.uuid().optional(),
    requestId: z.string().trim().min(1).max(100).optional(),
    from: instant.optional(),
    /** Exclusive upper bound. A plain date means "before that day starts". */
    to: instant.optional(),
  })
  .refine((q) => !(q.from && q.to) || q.from < q.to, { message: 'from must be before to', path: ['from'] })
  .refine((q) => !(q.entityId && !q.entityType), { message: 'entityType is required with entityId', path: ['entityType'] });
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuery>;

export const auditLogSelect = {
  id: true,
  action: true,
  entityType: true,
  entityId: true,
  branchId: true,
  actorRole: true,
  metadata: true,
  requestId: true,
  createdAt: true,
  actor: { select: { id: true, fullName: true } },
} satisfies Prisma.AuditLogSelect;

type AuditRow = Prisma.AuditLogGetPayload<{ select: typeof auditLogSelect }>;

/** BigInt ids are not valid JSON numbers: sent as strings. A null actor means "system". */
export function toAuditDto(row: AuditRow) {
  return { ...row, id: row.id.toString(), actor: row.actor ? { ...row.actor, role: row.actorRole } : null };
}
