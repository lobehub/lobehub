import { TRPCError } from '@trpc/server';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { viewService } from './delivery';
import { baseFeatures, protocol } from './plan';
import { sha256 } from './state';

const ttlMs = 10_000;
const pool = new Map<string, { expires: number; promise: Promise<readonly string[]> }>();

export function requireFeatures(supported: readonly string[], required: readonly string[]) {
  if (required.some((feature) => !supported.includes(feature))) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The worker does not support the requested turn.',
    });
  }
}

/** One in-flight compatibility probe per deployment. A token rotation cannot
 * reuse an earlier response. No worker call occurs under a topic lock. */
export async function negotiate(deployment: LoopDeployment) {
  const key = sha256(
    JSON.stringify([
      deployment.LOOP_DEPLOYMENT_ID,
      deployment.LOOP_WORKER_URL,
      deployment.LOOP_SERVICE_TOKEN,
    ]),
  );
  const cached = pool.get(key);
  const now = Date.now();
  if (cached && cached.expires > now) return cached.promise;
  const promise = viewService(deployment)
    .capabilities({ protocol, required: baseFeatures }, { timeoutMs: 2500 })
    .then((reply) => {
      if (reply.protocol !== protocol || !reply.version || reply.missing.length) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Incompatible agent worker protocol.',
        });
      }
      requireFeatures(reply.supported, baseFeatures);
      return Object.freeze([...reply.supported]);
    })
    .catch((error: unknown) => {
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The selected agent worker is unavailable.',
      });
    });
  if (pool.size >= 16) pool.delete(pool.keys().next().value!);
  pool.set(key, { expires: now + ttlMs, promise });
  try {
    return await promise;
  } catch (error) {
    if (pool.get(key)?.promise === promise) pool.delete(key);
    throw error;
  }
}
