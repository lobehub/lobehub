import type { LoopReservation } from '@lobechat/types';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import type { LobeChatDatabase } from '@/database/type';
import { detachMissingTurn } from '@/database/utils/loopBranch';
import type { InspectResponse } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { connection, records } from './execution';
import type { LoopState } from './state';

export async function stopDetached(db: LobeChatDatabase, turnId: string, runtime: InspectResponse) {
  if (runtime.found && !['committing', 'done', 'notifying', 'rejected'].includes(runtime.phase)) {
    await connection(db).dispatch.append({
      turnId,
      generation: runtime.generation,
      command: { kind: 'stop', commandId: 'deleted-' + turnId },
      wake: true,
    });
  }
}

// A parked receipt freezes billable time. After a wake it is only a lower
// bound. Never count the interval between the last heartbeat and discovery.
export function interruptedDuration(grant: LoopReservation, state?: LoopState, stoppedAt?: number) {
  if (grant.durationMs !== undefined && (!grant.parked || state?.phase === 'parked'))
    return grant.durationMs;
  const start = grant.startedAtMs;
  if (!Number.isFinite(start) || !start) return;
  const end = stoppedAt ?? state?.lastHeartbeatMs ?? start;
  const elapsed = Math.max(0, end - start - (state?.waitDurationMs ?? 0));
  return Math.max(elapsed, grant.durationMs ?? 0);
}

export async function cleanupDetached(
  db: LobeChatDatabase,
  turnId: string,
  grant: LoopReservation,
  runtime: InspectResponse,
  stoppedAt?: number,
) {
  const client = connection(db);
  await stopDetached(db, turnId, runtime);
  await client.trace.retire({ operationId: turnId });
  await detachMissingTurn(db, turnId, grant);
  if (grant.slotMode !== 'exempt') await releaseAgentRunSlot(grant.userId, turnId);
  const head = await records(db, turnId).get<LoopState>('head', 'state');
  const durationMs = interruptedDuration(grant, head?.data, stoppedAt);
  if (grant.holdRequested && durationMs === undefined)
    throw new Error('Missing activity evidence for a deleted operation');
  await settleAgentRunFee({
    operationId: turnId,
    userId: grant.userId,
    durationMs,
    reason: grant.parked ? 'interrupted' : (grant.reason ?? 'interrupted'),
  });
}
