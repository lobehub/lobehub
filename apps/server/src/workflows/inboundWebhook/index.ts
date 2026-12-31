import { getServerDB } from '@/database/core/db-adaptor';
import { appEnv } from '@/envs/app';
import { qstashClient } from '@/libs/qstash';
import {
  type InboundWebhookWakeTarget,
  wakeInboundWebhook,
  type WebhookWakeResult,
} from '@/server/services/inboundWebhook/waker';

export interface InboundWebhookWakePayload extends InboundWebhookWakeTarget {
  id: string;
}

const localTimers = new Map<string, { dueAt: number; timer: ReturnType<typeof setTimeout> }>();

/** One delayed run per webhook, or per group of it. Signals in the DB remain the recovery source of truth. */
export class InboundWebhookWorkflow {
  /**
   * @param options.keep never fold this wake into an earlier one: the merge window counts on it to
   * take the deliveries that come in until then
   */
  static async triggerWake(
    payload: InboundWebhookWakePayload,
    delaySeconds = 10,
    { keep = false }: { keep?: boolean } = {},
  ) {
    const slot = [payload.id, payload.group].filter(Boolean).join('.');
    if (appEnv.enableQueueAgentRuntime) {
      return qstashClient.publishJSON({
        body: payload,
        delay: Math.max(0, delaySeconds),
        flowControl: { key: `inbound-webhook.wake.${slot}`, parallelism: 1 },
        retries: 3,
        url: new URL(
          '/api/workflows/inbound-webhook/wake',
          appEnv.INTERNAL_APP_URL || appEnv.APP_URL,
        ).toString(),
      });
    }
    const key = [slot, payload.check].filter(Boolean).join('.');
    const dueAt = Date.now() + delaySeconds * 1000;
    const planned = keep ? undefined : localTimers.get(key);
    if (planned) {
      // The earlier wake takes everything along; a later one would only find nothing.
      if (planned.dueAt <= dueAt) return;
      clearTimeout(planned.timer);
    }
    const timer = setTimeout(async () => {
      if (!keep) localTimers.delete(key);
      try {
        const result = await wakeInboundWebhook(
          await getServerDB(),
          payload.id,
          {},
          { check: payload.check, group: payload.group },
        );
        if (result.outcome === 'deferred') await InboundWebhookWorkflow.triggerWake(payload, 30);
        await InboundWebhookWorkflow.continueWake(payload, result);
      } catch (error) {
        console.error('[inboundWebhook:workflow] Local wake failed', error);
      }
    }, delaySeconds * 1000);
    timer.unref?.();
    if (!keep) localTimers.set(key, { dueAt, timer });
  }

  /** The wakes that follow one: for what still waits, and for a batch a live run was given. */
  static async continueWake(
    { group, id }: InboundWebhookWakePayload,
    { check, outcome }: WebhookWakeResult,
  ) {
    if (outcome === 'more') await InboundWebhookWorkflow.triggerWake({ group, id }, 1);
    if (check)
      await InboundWebhookWorkflow.triggerWake(
        { check: check.token, group: check.group, id },
        check.delaySeconds,
      );
  }
}
