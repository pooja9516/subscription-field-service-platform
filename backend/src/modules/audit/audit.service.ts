import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { auditLogSelect, toAuditDto, type ListAuditLogsQuery } from './audit.schemas';

/**
 * Writes an audit entry using the caller's transaction client, so the audit row
 * is committed if and only if the change it describes is committed.
 * Never put secrets (passwords, tokens, signatures) in `metadata`.
 * The table is append-only: a database trigger rejects UPDATE and DELETE.
 */
export interface AuditEntry {
  actor: { id: string; role: Role } | null; // null = system / payment provider
  action: string; // "<entity>.<verb>", e.g. "user.created"
  entityType: string;
  entityId: string;
  branchId?: string | null;
  metadata?: Prisma.InputJsonValue;
  requestId?: string;
}

export async function recordAudit(tx: Prisma.TransactionClient, entry: AuditEntry): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: entry.actor?.id ?? null,
      actorRole: entry.actor?.role ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      branchId: entry.branchId ?? null,
      ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
      requestId: entry.requestId ?? null,
    },
  });
}

/**
 * Super Admin: everything. Branch Admin: entries tagged with their branch only
 * (platform-wide entries such as catalogue changes have no branch and stay hidden).
 */
function auditScope(ctx: RequestContext): Prisma.AuditLogWhereInput {
  return ctx.actor.role === Role.SUPER_ADMIN ? {} : { branchId: ctx.actor.branchId ?? '00000000-0000-0000-0000-000000000000' };
}

export async function listAuditLogs(ctx: RequestContext, query: ListAuditLogsQuery) {
  const conditions: Prisma.AuditLogWhereInput[] = [];
  if (query.entityType) conditions.push({ entityType: query.entityType });
  if (query.entityId) conditions.push({ entityId: query.entityId });
  if (query.action) {
    conditions.push(query.action.endsWith('.') ? { action: { startsWith: query.action } } : { action: query.action });
  }
  if (query.actorId) conditions.push({ actorId: query.actorId });
  if (query.systemOnly !== undefined) conditions.push({ actorId: query.systemOnly ? null : { not: null } });
  if (query.branchId) conditions.push({ branchId: query.branchId });
  if (query.requestId) conditions.push({ requestId: query.requestId });
  if (query.from) conditions.push({ createdAt: { gte: query.from } });
  if (query.to) conditions.push({ createdAt: { lt: query.to } });
  // Filters can only narrow the role scope, never widen it.
  const where: Prisma.AuditLogWhereInput = { AND: [...conditions, auditScope(ctx)] };

  const [rows, total] = await prisma.$transaction([
    prisma.auditLog.findMany({ where, select: auditLogSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...toSkipTake(query) }),
    prisma.auditLog.count({ where }),
  ]);
  return { items: rows.map(toAuditDto), total };
}
