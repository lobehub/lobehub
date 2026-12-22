import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { type LoopState, type Scope, sha256 } from './state';

export const retentionDays = () => {
  const days = Number(process.env.LOOP_TRACE_RETENTION_DAYS);
  return Number.isSafeInteger(days) && days > 0 && days <= 3650 ? days : 30;
};

export const archiveRoot = (tenant: string, operationId: string) =>
  `agent-traces/v1/${sha256(tenant)}/${sha256(operationId)}/`;

export function setTraceDestination(plan: Plan, scope: Scope, turnId: string, now: Date) {
  if (plan.tracePolicy !== 'full') return;
  const root = archiveRoot(JSON.stringify([scope.workspaceId ?? null, scope.userId]), turnId);
  plan.tracePrefix = root;
  plan.traceExpiresAtMs = BigInt(now.getTime() + retentionDays() * 86400000);
  return root;
}

// The terminal transaction can name the first complete export before the
// asynchronous upload. Readers still require the live publication from Go.
export function terminalSnapshot(scope: Scope, id: string, state: LoopState) {
  const prefix = archiveRoot(JSON.stringify([scope.workspaceId ?? null, scope.userId]), id);
  return state.tracePolicy === 'full' && state.traceRef === prefix
    ? prefix + 'snapshot.json.zst'
    : null;
}

export function snapshotRevision(
  root: string,
  key: string | undefined,
  revision: number,
  state: string,
) {
  if (!root || !key || !Number.isSafeInteger(revision) || revision < 1) return;
  if (state === 'ready' && key === root + 'snapshot.json.zst') return 0;
  if (
    (state === 'ready' || state === 'recording') &&
    key === root + 'snapshot-' + revision + '.json.zst'
  )
    return revision;
}
