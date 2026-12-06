import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import {
  planSelect,
  serviceSelect,
  type CreatePlanInput,
  type CreateServiceInput,
  type ListPlansQuery,
  type ListServicesQuery,
  type UpdatePlanInput,
  type UpdateServiceInput,
} from './catalog.schemas';

/**
 * Catalogue visibility: the Super Admin manages the full catalogue; every other
 * role only ever sees what can currently be bought (active plans of active services).
 */
const seesFullCatalogue = (ctx: RequestContext) => ctx.actor.role === Role.SUPER_ADMIN;

function diff<T extends Record<string, unknown>>(before: T, after: T, keys: readonly (keyof T)[]) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of keys) {
    if (before[key] !== after[key]) changes[key as string] = { from: before[key], to: after[key] };
  }
  return changes;
}

export async function listServices(ctx: RequestContext, query: ListServicesQuery) {
  const filters: Prisma.ServiceWhereInput = {
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { code: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  // Visibility is AND-ed with the caller's filters: filters can narrow results,
  // never widen or replace the rule (asking for inactive items returns nothing).
  const where: Prisma.ServiceWhereInput = seesFullCatalogue(ctx) ? filters : { AND: [filters, { isActive: true }] };

  const [items, total] = await prisma.$transaction([
    prisma.service.findMany({ where, select: serviceSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.service.count({ where }),
  ]);
  return { items, total };
}

export async function getService(ctx: RequestContext, id: string) {
  const full = seesFullCatalogue(ctx);
  const service = await prisma.service.findUnique({
    where: { id },
    select: {
      ...serviceSelect,
      plans: {
        where: full ? {} : { isActive: true },
        select: { id: true, code: true, name: true, priceMinor: true, currency: true, durationMonths: true, isActive: true },
        orderBy: [{ priceMinor: 'asc' }, { id: 'asc' }],
      },
    },
  });
  if (!service || (!full && !service.isActive)) throw new NotFoundError('Service');
  return service;
}

export async function createService(ctx: RequestContext, input: CreateServiceInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      const service = await tx.service.create({
        data: { code: input.code, name: input.name, description: input.description ?? null },
        select: serviceSelect,
      });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'service.created',
        entityType: 'service',
        entityId: service.id,
        metadata: { code: service.code, name: service.name },
        requestId: ctx.requestId,
      });
      return service;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('A service with this code or name already exists');
    throw err;
  }
}

export async function updateService(ctx: RequestContext, id: string, input: UpdateServiceInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      const before = await tx.service.findUnique({ where: { id }, select: serviceSelect });
      if (!before) throw new NotFoundError('Service');
      const updated = await tx.service.update({ where: { id }, data: input, select: serviceSelect });
      const changes = diff(before, updated, ['name', 'description', 'isActive']);
      if (Object.keys(changes).length > 0) {
        await recordAudit(tx, {
          actor: ctx.actor,
          action: changes.isActive ? (updated.isActive ? 'service.activated' : 'service.deactivated') : 'service.updated',
          entityType: 'service',
          entityId: id,
          metadata: { changes } as Prisma.InputJsonValue,
          requestId: ctx.requestId,
        });
      }
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('A service with this name already exists');
    throw err;
  }
}

export async function listPlans(ctx: RequestContext, query: ListPlansQuery) {
  const filters: Prisma.PlanWhereInput = {
    ...(query.serviceId ? { serviceId: query.serviceId } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
  };
  const where: Prisma.PlanWhereInput = seesFullCatalogue(ctx)
    ? filters
    : { AND: [filters, { isActive: true, service: { isActive: true } }] };

  const [items, total] = await prisma.$transaction([
    prisma.plan.findMany({ where, select: planSelect, orderBy: [{ priceMinor: 'asc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.plan.count({ where }),
  ]);
  return { items, total };
}

export async function getPlan(ctx: RequestContext, id: string) {
  const plan = await prisma.plan.findUnique({ where: { id }, select: planSelect });
  if (!plan || (!seesFullCatalogue(ctx) && !(plan.isActive && plan.service.isActive))) {
    throw new NotFoundError('Plan');
  }
  return plan;
}

export async function createPlan(ctx: RequestContext, input: CreatePlanInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      const service = await tx.service.findUnique({ where: { id: input.serviceId }, select: { isActive: true } });
      if (!service || !service.isActive) throw new BusinessRuleError('Service does not exist or is inactive');

      const plan = await tx.plan.create({ data: input, select: planSelect });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'plan.created',
        entityType: 'plan',
        entityId: plan.id,
        metadata: {
          serviceId: plan.serviceId,
          code: plan.code,
          priceMinor: plan.priceMinor,
          currency: plan.currency,
          durationMonths: plan.durationMonths,
        },
        requestId: ctx.requestId,
      });
      return plan;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('A plan with this code, or this name for the service, already exists');
    throw err;
  }
}

/**
 * Updates the *current offer* only. Existing subscriptions are unaffected: they
 * hold their own snapshot of name, price, duration and terms. The audit log
 * keeps the old and new values, which gives the full price history.
 */
export async function updatePlan(ctx: RequestContext, id: string, input: UpdatePlanInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      const before = await tx.plan.findUnique({ where: { id }, select: planSelect });
      if (!before) throw new NotFoundError('Plan');
      const updated = await tx.plan.update({ where: { id }, data: input, select: planSelect });
      const changes = diff(before, updated, ['name', 'priceMinor', 'durationMonths', 'terms', 'isActive']);
      if (Object.keys(changes).length > 0) {
        await recordAudit(tx, {
          actor: ctx.actor,
          action: changes.isActive ? (updated.isActive ? 'plan.activated' : 'plan.deactivated') : 'plan.updated',
          entityType: 'plan',
          entityId: id,
          metadata: { changes } as Prisma.InputJsonValue,
          requestId: ctx.requestId,
        });
      }
      return updated;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('Another plan of this service already has this name');
    throw err;
  }
}
