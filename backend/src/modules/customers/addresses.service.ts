import { Prisma, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { loadCustomerInScope } from './customers.service';
import {
  addressSelect,
  LOCATION_FIELDS,
  type AddressDto,
  type CreateAddressInput,
  type UpdateAddressInput,
} from './customers.schemas';

const LIVE_STATUSES: SubscriptionStatus[] = [SubscriptionStatus.PENDING, SubscriptionStatus.ACTIVE];

/**
 * Loads an address that belongs to the given (in-scope) customer and locks its
 * row, so a concurrent subscription purchase for this address (which locks the
 * same row) cannot interleave with an edit, archive or delete.
 */
async function lockAddress(tx: Prisma.TransactionClient, customerId: string, addressId: string): Promise<AddressDto> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM addresses WHERE id = ${addressId}::uuid AND customer_id = ${customerId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError('Address');
  return tx.address.findUniqueOrThrow({ where: { id: addressId }, select: addressSelect });
}

async function subscriptionUsage(tx: Prisma.TransactionClient, addressId: string) {
  const [live, total] = await Promise.all([
    tx.subscription.count({ where: { addressId, status: { in: LIVE_STATUSES } } }),
    tx.subscription.count({ where: { addressId } }),
  ]);
  return { live, total };
}

export async function listAddresses(ctx: RequestContext, customerId: string, includeArchived: boolean): Promise<AddressDto[]> {
  await loadCustomerInScope(ctx, customerId);
  return prisma.address.findMany({
    where: { customerId, ...(includeArchived ? {} : { archivedAt: null }) },
    select: addressSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

export async function getAddress(ctx: RequestContext, customerId: string, addressId: string): Promise<AddressDto> {
  await loadCustomerInScope(ctx, customerId);
  const address = await prisma.address.findFirst({ where: { id: addressId, customerId }, select: addressSelect });
  if (!address) throw new NotFoundError('Address');
  return address;
}

export async function createAddress(ctx: RequestContext, customerId: string, input: CreateAddressInput): Promise<AddressDto> {
  return prisma.$transaction(async (tx) => {
    const customer = await loadCustomerInScope(ctx, customerId, tx);
    const address = await tx.address.create({
      data: { ...input, label: input.label ?? null, line2: input.line2 ?? null, customerId },
      select: addressSelect,
    });
    await recordAudit(tx, {
      actor: ctx.actor,
      action: 'address.created',
      entityType: 'address',
      entityId: address.id,
      branchId: customer.branchId,
      metadata: { customerId },
      requestId: ctx.requestId,
    });
    return address;
  });
}

export async function updateAddress(
  ctx: RequestContext,
  customerId: string,
  addressId: string,
  input: UpdateAddressInput,
): Promise<AddressDto> {
  return prisma.$transaction(async (tx) => {
    const customer = await loadCustomerInScope(ctx, customerId, tx);
    const before = await lockAddress(tx, customerId, addressId);

    if (before.archivedAt) throw new ConflictError('Archived addresses cannot be changed');

    // Changing *where* an address is would silently rewrite where existing
    // services were installed. Once used by a subscription, only the label may change.
    const locationChanged = LOCATION_FIELDS.filter((f) => input[f] !== undefined && input[f] !== before[f]);
    if (locationChanged.length > 0) {
      const usage = await subscriptionUsage(tx, addressId);
      if (usage.total > 0) {
        throw new ConflictError('This address is used by a subscription; add a new address instead of changing its location', {
          fields: locationChanged,
        });
      }
    }

    const updated = await tx.address.update({ where: { id: addressId }, data: input, select: addressSelect });

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['label', ...LOCATION_FIELDS] as const) {
      if (before[key] !== updated[key]) changes[key] = { from: before[key], to: updated[key] };
    }
    if (Object.keys(changes).length > 0) {
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'address.updated',
        entityType: 'address',
        entityId: addressId,
        branchId: customer.branchId,
        metadata: { customerId, changes } as Prisma.InputJsonValue,
        requestId: ctx.requestId,
      });
    }
    return updated;
  });
}

/**
 * Removes an address from use:
 *   - never used by a subscription      -> hard delete
 *   - used only by ended subscriptions  -> archive (kept for history)
 *   - used by a pending/active one      -> 409, the service must be ended first
 */
export async function removeAddress(
  ctx: RequestContext,
  customerId: string,
  addressId: string,
): Promise<{ id: string; result: 'deleted' | 'archived' }> {
  return prisma.$transaction(async (tx) => {
    const customer = await loadCustomerInScope(ctx, customerId, tx);
    const address = await lockAddress(tx, customerId, addressId);
    if (address.archivedAt) return { id: addressId, result: 'archived' as const }; // idempotent

    const usage = await subscriptionUsage(tx, addressId);
    if (usage.live > 0) {
      throw new ConflictError('Address has pending or active subscriptions and cannot be removed', {
        liveSubscriptions: usage.live,
      });
    }

    const audit = {
      actor: ctx.actor,
      entityType: 'address',
      entityId: addressId,
      branchId: customer.branchId,
      metadata: { customerId },
      requestId: ctx.requestId,
    };

    if (usage.total === 0) {
      await tx.address.delete({ where: { id: addressId } });
      await recordAudit(tx, { ...audit, action: 'address.deleted' });
      return { id: addressId, result: 'deleted' as const };
    }

    await tx.address.update({ where: { id: addressId }, data: { archivedAt: new Date() } });
    await recordAudit(tx, { ...audit, action: 'address.archived' });
    return { id: addressId, result: 'archived' as const };
  });
}
