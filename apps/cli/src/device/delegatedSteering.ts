import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { z } from 'zod';

import type { HeteroSteerClient } from '../utils/heteroSteer';
import type { DelegatedTransport } from './delegatedTransport';

const request = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('steer'),
    acceptsControl: z.boolean().optional(),
    acceptsImageAttachments: z.boolean().optional(),
    acceptsImages: z.boolean().optional(),
    holdSteer: z.boolean().optional(),
  }),
  z.strictObject({ mode: z.literal('returnSteer'), messageId: z.string().min(1).max(128) }),
  z.strictObject({
    mode: z.literal('steerControl'),
    controlId: z.string().uuid(),
    report: z.discriminatedUnion('status', [
      z.object({ status: z.literal('unsupported') }),
      z.object({ status: z.literal('error'), error: z.string().max(4000) }),
      z.object({ status: z.literal('ok'), data: z.object({ cancelled: z.boolean() }).optional() }),
    ]),
  }),
]);
export type SteeringRequest = z.infer<typeof request>;
const envelope = z.strictObject({ id: z.string().uuid(), body: request });

export const steeringResult = z.object({
  control: z
    .object({
      command: z.literal('cancel_steer'),
      id: z.string().uuid(),
      createdAt: z.number(),
      params: z.object({ messageId: z.string().min(1) }),
    })
    .nullish(),
  message: z
    .object({
      messageId: z.string().min(1),
      content: z.string(),
      imageList: z.array(z.object({ id: z.string(), url: z.string() })).optional(),
      requiresImages: z.literal(true).optional(),
    })
    .nullable(),
  steerable: z.literal(false).optional(),
});

/** Only the signed-in device owns credentials. Its child can exchange
 * queue deliveries for this transport, never change the dispatch or URL. */
export function forwardSteering(child: ChildProcess, transport: DelegatedTransport) {
  child.on('message', async (message) => {
    const parsed = envelope.safeParse(message);
    if (!parsed.success) return;
    const { id, body } = parsed.data;
    const steering = await transport.steering(body).catch(() => null);
    if (child.connected) child.send({ id, steering }, () => {});
  });
}

function exchange(body: SteeringRequest, signal?: AbortSignal) {
  return new Promise<z.infer<typeof steeringResult>>((resolve, reject) => {
    const id = randomUUID();
    const finish = (value?: unknown) => {
      clearTimeout(timeout);
      process.off('message', receive);
      process.off('disconnect', cancel);
      signal?.removeEventListener('abort', cancel);
      const result = steeringResult.safeParse(value);
      if (result.success) resolve(result.data);
      else reject(new Error('Delegated steering unavailable'));
    };
    const receive = (message: unknown) => {
      const reply = message as { id?: unknown; steering?: unknown } | null;
      if (reply?.id === id) finish(reply.steering);
    };
    const cancel = () => finish();
    const timeout = setTimeout(cancel, 12_000);
    if (!process.connected || !process.send || signal?.aborted) return cancel();
    process.on('message', receive);
    process.once('disconnect', cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    process.send({ id, body }, (error: Error | null) => {
      if (error) cancel();
    });
  });
}

/** Reuse the standard session adapter, including provider-specific replay,
 * image support and cancellation. Each request is a short operation under
 * the turn lock. Wait between empty reads here, outside that transaction. */
export function delegatedSteeringClient(): HeteroSteerClient {
  return {
    aiAgent: {
      waitHeteroSteer: {
        mutate: async (
          { operationId: _operation, blockMs: _block, ...options },
          { signal } = {},
        ) => {
          const result = await exchange({ mode: 'steer', ...options }, signal);
          if (!result.message && !result.control && result.steerable !== false)
            await delay(1500, undefined, { signal });
          return result;
        },
      },
      returnHeteroSteer: {
        mutate: ({ messageId }) => exchange({ mode: 'returnSteer', messageId }),
      },
      reportHeteroControlResult: {
        mutate: ({ controlId, operationId: _operation, ...report }) =>
          exchange(request.parse({ mode: 'steerControl', controlId, report })),
      },
    },
  };
}
