import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { NotFoundError } from '../../lib/errors';
import { customerScopeFilter } from '../customers/customers.service';
import { invoiceSelect, paymentSelect, toInvoiceDto, type ListInvoicesQuery } from './billing.schemas';

/** Invoices are visible to whoever can see the subscription's customer. */
export function invoiceScope(ctx: RequestContext): Prisma.InvoiceWhereInput {
  return { subscription: { customer: customerScopeFilter(ctx) } };
}

export async function listInvoices(ctx: RequestContext, query: ListInvoicesQuery) {
  const filters: Prisma.InvoiceWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.subscriptionId ? { subscriptionId: query.subscriptionId } : {}),
    ...(query.customerId ? { subscription: { customerId: query.customerId } } : {}),
  };
  const where: Prisma.InvoiceWhereInput = { AND: [filters, invoiceScope(ctx)] };

  const [items, total] = await prisma.$transaction([
    prisma.invoice.findMany({ where, select: invoiceSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.invoice.count({ where }),
  ]);
  return { items: items.map(toInvoiceDto), total };
}

export async function getInvoice(ctx: RequestContext, id: string) {
  const invoice = await prisma.invoice.findFirst({
    where: { AND: [{ id }, invoiceScope(ctx)] },
    select: { ...invoiceSelect, payments: { select: paymentSelect, orderBy: { createdAt: 'asc' } } },
  });
  if (!invoice) throw new NotFoundError('Invoice');
  return toInvoiceDto(invoice);
}
