import { redisService } from '@/server/services/redis';
import { InboundWebhookWorkflow } from '@/server/workflows/inboundWebhook';

/**
 * Wake a webhook for whatever still waits (sweep). Scheduling stays outside the worker to keep the
 * static graph acyclic.
 */
export async function scheduleInboundWebhookWake(id: string, delaySeconds = 10): Promise<void> {
  if (!(await redisService.inboundWebhook.claimWakeWindow(id))) return;
  try {
    await InboundWebhookWorkflow.triggerWake({ id }, delaySeconds);
  } catch (error) {
    console.error('[inboundWebhook:schedule] Could not enqueue wake', id, error);
    // Durable pending signals are retried by sweep even while the debounce claim is held.
    throw error;
  }
}

/**
 * Wake one group (thread) of a webhook for a delivery: at once when nothing came in lately, else
 * at the end of the current 10-second window, together with everything else that comes in by then.
 */
export async function scheduleInboundWebhookGroupWake(id: string, group: string): Promise<void> {
  const delayMs = await redisService.inboundWebhook.enterWakeWindow(id, group);
  if (delayMs === undefined) return;
  try {
    await InboundWebhookWorkflow.triggerWake({ group, id }, Math.ceil(delayMs / 1000), {
      keep: true,
    });
  } catch (error) {
    console.error('[inboundWebhook:schedule] Could not enqueue wake', id, error);
    await redisService.inboundWebhook.leaveWakeWindow(id, group);
    throw error;
  }
}
