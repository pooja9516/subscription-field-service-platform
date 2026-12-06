import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { BusinessRuleError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import {
  customerSelect,
  type CreateCustomerInput,
  type CustomerDto,
  type ListCustomersQuery,
  type UpdateCustomerInput,
} from './customers.schemas';

/**
 * Scope rule shared by every customer and address operation:
 *   SUPER_ADMIN    any customer
 *   BRANCH_ADMIN   customers of their own branch
 *   CUSTOMER       only the customer record linked to their own login
 * Anything else is reported as "not found" so other customers' existence is not revealed.
 */
export async function loadCustomerInScope(
  ctx: RequestContext,
  customerId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<CustomerDto> {
  const customer = await db.customer.findUnique({ where: { id: customerId }, select: customerSelect });
  if (!customer || !isInScope(ctx, customer)) throw new NotFoundError('Customer');
  return customer;
}

/**
 * The same scope rule as a Prisma filter on customers, for queries on records
 * that belong to a customer (subscriptions, invoices, payments). AND it with
 * the caller's filters; never replace them.
 */
export function customerScopeFilter(ctx: RequestContext): Prisma.CustomerWhereInput {
  switch (ctx.actor.role) {
    case Role.SUPER_ADMIN:
      return {};
    case Role.BRANCH_ADMIN:
      return { branchId: ctx.actor.branchId! };
    case Role.CUSTOMER:
      return { userId: ctx.actor.id };
    default:
      return { id: { in: [] } }; // matches nothing
  }
}

function isInScope(ctx: RequestContext, customer: CustomerDto): boolean {
  switch (ctx.actor.role) {
    case Role.SUPER_ADMIN:
      return true;
    case Role.BRANCH_ADMIN:
      return customer.branchId === ctx.actor.branchId;
    case Role.CUSTOMER:
      return customer.userId === ctx.actor.id;
    default:
      return false;
  }
}

export async function createCustomer(ctx: RequestContext, input: CreateCustomerInput): Promise<CustomerDto> {
  let branchId = input.branchId;
  if (ctx.actor.role === Role.BRANCH_ADMIN) {
    if (branchId && branchId !== ctx.actor.branchId) throw new ForbiddenError('Cannot create customers in another branch');
    branchId = ctx.actor.branchId!;
  }
  if (!branchId) throw new ValidationError([{ location: 'body', path: 'branchId', message: 'is required' }]);

  return prisma.$transaction(async (tx) => {
    const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { isActive: true } });
    if (!branch || !branch.isActive) throw new BusinessRuleError('Branch does not exist or is inactive');

    const customer = await tx.customer.create({
      data: { branchId, fullName: input.fullName, email: input.email ?? null, phone: input.phone ?? null },
      select: customerSelect,
    });
    await recordAudit(tx, {
      actor: ctx.actor,
      action: 'customer.created',
      entityType: 'customer',
      entityId: customer.id,
      branchId,
      requestId: ctx.requestId,
    });
    return customer;
  });
}

export async function listCustomers(
  ctx: RequestContext,
  query: ListCustomersQuery,
): Promise<{ items: CustomerDto[]; total: number }> {
  const filters: Prisma.CustomerWhereInput = {
    ...(query.branchId ? { branchId: query.branchId } : {}),
    ...(query.search
      ? {
          OR: [
            { fullName: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
            { phone: { contains: query.search } },
          ],
        }
      : {}),
  };
  const where: Prisma.CustomerWhereInput =
    ctx.actor.role === Role.BRANCH_ADMIN ? { AND: [filters, { branchId: ctx.actor.branchId! }] } : filters;

  const [items, total] = await prisma.$transaction([
    prisma.customer.findMany({ where, select: customerSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.customer.count({ where }),
  ]);
  return { items, total };
}

export async function getCustomer(ctx: RequestContext, customerId: string) {
  const customer = await loadCustomerInScope(ctx, customerId);
  const [activeAddresses, subscriptionsByStatus] = await Promise.all([
    prisma.address.count({ where: { customerId, archivedAt: null } }),
    prisma.subscription.groupBy({ by: ['status'], where: { customerId }, _count: { _all: true } }),
  ]);
  const subscriptions = Object.fromEntries(subscriptionsByStatus.map((g) => [g.status, g._count._all]));
  return { ...customer, summary: { activeAddresses, subscriptions } };
}

export async function updateCustomer(
  ctx: RequestContext,
  customerId: string,
  input: UpdateCustomerInput,
): Promise<CustomerDto> {
  return prisma.$transaction(async (tx) => {
    const before = await loadCustomerInScope(ctx, customerId, tx);
    const updated = await tx.customer.update({ where: { id: customerId }, data: input, select: customerSelect });

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['fullName', 'email', 'phone'] as const) {
      if (before[key] !== updated[key]) changes[key] = { from: before[key], to: updated[key] };
    }
    if (Object.keys(changes).length > 0) {
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'customer.updated',
        entityType: 'customer',
        entityId: customerId,
        branchId: updated.branchId,
        metadata: { changes } as Prisma.InputJsonValue,
        requestId: ctx.requestId,
      });
    }
    return updated;
  });
}
