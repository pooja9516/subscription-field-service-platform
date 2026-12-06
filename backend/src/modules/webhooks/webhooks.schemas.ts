import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });

export const simulateBody = z
  .object({
    outcome: z.enum(['success', 'failure', 'amount_mismatch']),
    /** Send the SAME event this many times, concurrently: tests duplicate handling. */
    deliveries: z.int().min(1).max(5).default(1),
    /** Deliver later (in the background): tests delayed / out-of-order webhooks. */
    delaySeconds: z.int().min(0).max(60).default(0),
    failureReason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type SimulateBody = z.infer<typeof simulateBody>;
