import { Code, ConnectError } from '@connectrpc/connect';
import { sql } from 'drizzle-orm';

import { launchData } from '@/database/models/agentTurn/authorization';
import { type Plan, PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { decode, encode, type LockedTurn, sha256 } from './state';

type Entry = { compiled: boolean; body: string; digest: string; expires: number; stamp: string };
type Stored = { rebuild: boolean; digest: string; plan: string | null; stamp: string };

// Keep only the validated, credential-free protobuf. Never memoize a source
// clock, authorization decision, tool grant, database context or vault row.
const byteLimit = 32 * 1024 * 1024;
const entryLimit = 512;
const lifetime = 60_000;
const cache = new Map<string, Entry>();
let bytes = 0;
let sweep: ReturnType<typeof setTimeout> | undefined;

function discard(key: string) {
  const item = cache.get(key);
  if (!item) return;
  bytes -= item.body.length; // base64, ASCII
  cache.delete(key);
  if (!cache.size && sweep) {
    clearTimeout(sweep);
    sweep = undefined;
  }
}

function schedule() {
  if (sweep || !cache.size) return;
  const earliest = cache.values().next().value!;
  sweep = setTimeout(
    () => {
      sweep = undefined;
      const now = Date.now();
      for (const [key, item] of cache) {
        if (item.expires > now) break;
        discard(key);
      }
      schedule();
    },
    Math.max(1, earliest.expires - Date.now()),
  );
  sweep.unref?.();
}

type Key = {
  id: string;
  workspaceId: string | null;
  userId: string;
  agentId: string | null;
  deploymentId: string;
};
const keyOf = ({ row, state }: LockedTurn) =>
  JSON.stringify([state.deploymentId, row.workspaceId, row.userId, row.agentId, row.id]);
export function remember(
  key: string,
  body: string,
  digest: string,
  stamp: string,
  compiled = true,
) {
  discard(key);
  if (body.length > byteLimit) return;
  while (cache.size >= entryLimit || bytes + body.length > byteLimit)
    discard(cache.keys().next().value!);
  cache.set(key, { body, digest, stamp, compiled, expires: Date.now() + lifetime });
  bytes += body.length;
  schedule();
}
export function warmPlan(scope: Key, plan: Plan, digest: string, stamp: string) {
  const key = JSON.stringify([
    scope.deploymentId,
    scope.workspaceId,
    scope.userId,
    scope.agentId,
    scope.id,
  ]);
  remember(key, encode(PlanSchema, plan), digest, stamp);
}

export function forgetPlan(turn: LockedTurn) {
  discard(keyOf(turn));
}

// Check the digest and tuple identity at the very same database snapshot as
// the policy clock. xmin alone cannot distinguish two changes within one
// transaction. Rewrites that move the row cause a harmless cold read.
export function planProjection(turn: LockedTurn) {
  const key = keyOf(turn);
  const candidate = cache.get(key);
  const known = candidate && candidate.expires > Date.now() ? candidate : undefined;
  const stamp = launchData.stamp;
  const fields = {
    digest: launchData.digest,
    rebuild: sql<boolean>`coalesce((${launchData.rebuild})::boolean,false)`,
    stamp,
    plan: known
      ? sql<
          string | null
        >`case when ${launchData.digest}=${known.digest} and (${stamp})=${known.stamp} then null else ${launchData.plan} end`
      : launchData.plan,
  };
  function read(stored?: Stored) {
    const { plan, digest } = stored ?? {};
    const hit = known && plan === null && known.digest === digest && known.stamp === stored?.stamp;
    const body = hit ? known.body : plan;
    if (!stored || !digest || !body || (!hit && sha256(body) !== digest)) {
      discard(key);
      throw new ConnectError('Plan unavailable', Code.FailedPrecondition);
    }
    // Each caller can modify its own instance (lease, route and tools).
    const result = decode(PlanSchema, body);
    if (!hit) remember(key, body, digest, stored.stamp, !stored.rebuild);
    return result;
  }
  return {
    fields,
    read,
    cold: (stored: Stored) =>
      stored.rebuild &&
      !(
        known?.compiled &&
        stored.plan === null &&
        known.digest === stored.digest &&
        known.stamp === stored.stamp
      ),
    compiled: (stored: Stored, value: Plan) =>
      remember(key, encode(PlanSchema, value), stored.digest, stored.stamp),
  };
}
