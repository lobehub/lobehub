import type { Context } from 'hono';
import { z } from 'zod';

import { reportRunToOwnerChannel } from '@/business/server/channel/ownerReport';
import { getServerDB } from '@/database/core/db-adaptor';
import { clearDeliveredRunUnread } from '@/server/services/inboundWebhook/deliveredRun';

const payloadSchema = z.object({
  accountId: z.string().uuid(),
  operationId: z.string().min(1),
});

/**
 * Completion of a run an inbound mail woke: posts its answer to the owner's direct Channel.
 * The envelope carries identity only; the answer is read from storage, and a redelivery finds
 * the post already there.
 */
export async function agentInboxReport(c: Context): Promise<Response> {
  const body = payloadSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid inbox report' }, 400);

  try {
    const db = await getServerDB();
    const result = await reportRunToOwnerChannel(db, body.data);
    await clearDeliveredRunUnread(db, body.data.operationId, result);

    return c.json({ result, success: true });
  } catch (error) {
    console.error('[agentInboxReport] reporting run %s failed:', body.data.operationId, error);
    return c.json({ error: 'Inbox report failed' }, 500);
  }
}
