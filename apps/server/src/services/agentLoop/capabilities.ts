import { TRPCError } from '@trpc/server';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { GatewayRoute } from '@/server/modules/AgentLoop/proto/plan_pb';

import { viewService } from './delivery';
import { baseFeatures, executionFeature, protocol } from './protocol';
import { sha256 } from './state';

type Profile = { gateway: GatewayRoute; supported: readonly string[] };
const pool = new Map<string, Promise<Profile>>();
const usableVersion = (n: bigint) => n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER);

// Standalone and hybrid both require a Go coordinator. Even when both
// authorities live at the edge the runtime never publishes to a pure DO.
export function validGateway(route?: GatewayRoute): route is GatewayRoute {
  if (!route || route.engine !== 'go-v1' || !usableVersion(route.agentRouteVersion)) return false;
  const { agentAuthority, deviceAuthority, deviceRouteVersion, mode } = route;
  if (
    !['go', 'edge'].includes(agentAuthority) ||
    !['go', 'edge', 'disabled'].includes(deviceAuthority)
  )
    return false;
  if (
    deviceAuthority === 'disabled' ? deviceRouteVersion !== 0n : !usableVersion(deviceRouteVersion)
  )
    return false;
  const hybrid = agentAuthority === 'edge' || deviceAuthority === 'edge';
  return mode === (hybrid ? 'hybrid' : 'standalone');
}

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
  if (cached) return cached;
  const promise = viewService(deployment)
    .capabilities({ protocol, required: [...baseFeatures, executionFeature] }, { timeoutMs: 2500 })
    .then((reply) => {
      if (
        reply.protocol !== protocol ||
        reply.version !== 1n ||
        reply.missing.length ||
        !validGateway(reply.gateway)
      ) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Incompatible agent worker protocol.',
        });
      }
      requireFeatures(reply.supported, [...baseFeatures, executionFeature]);
      const supported =
        reply.gateway.deviceAuthority === 'disabled'
          ? reply.supported.filter(
              (key) =>
                ![
                  'device.v1',
                  'mcp.device.v1',
                  'skill.device.v1',
                  'hetero.v1',
                  'workspace-device.v1',
                ].includes(key),
            )
          : [...reply.supported];
      return Object.freeze({
        gateway: Object.freeze(reply.gateway),
        supported: Object.freeze(supported),
      });
    })
    .catch((error: unknown) => {
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The selected agent worker is unavailable.',
      });
    });
  if (pool.size >= 16) pool.delete(pool.keys().next().value!);
  pool.set(key, promise);
  try {
    return await promise;
  } finally {
    // A completed probe must not authorize the next turn after a rollback.
    if (pool.get(key) === promise) pool.delete(key);
  }
}
