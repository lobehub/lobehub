import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import { enqueue } from './delivery';
import { type LockedTurn, sha256 } from './state';
import { readTurn, withLockedTurn, writeState } from './transaction';

function conversation(turn: LockedTurn): SteerQueueScope | undefined {
  const { row, state } = turn;
  if (!row.topicId || !state.branchId || state.accessRevoked || state.child || state.agentShare)
    return;
  return { topicId: row.topicId, threadId: row.threadId ?? null, userId: row.userId };
}

/** An upgraded topic may be claimed by a new send while the previous
 * executor is draining Redis. Keep its unconsumed batch in Redis, and hand
 * off responsibility for the next check under the new operation's lock. */
export async function inheritLegacyQueue(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  actor: { userId: string; workspaceId?: string | null },
  scope: SteerQueueScope,
  messageId: string,
) {
  return withLockedTurn(db, deployment, turnId, async (turn) => {
    const actual = conversation(turn);
    if (
      !actual ||
      actual.userId !== actor.userId ||
      actual.userId !== scope.userId ||
      actual.topicId !== scope.topicId ||
      actual.threadId !== (scope.threadId ?? null) ||
      (turn.row.workspaceId ?? null) !== (actor.workspaceId ?? null)
    )
      return false;
    // Late handoffs need their own durable signal even when this turn's
    // earlier drain has already been acknowledged. A retry of this batch
    // coalesces using the stable user message ID.
    const key = sha256(messageId);
    if (
      !turn.state.legacyQueue ||
      (turn.state.phase === 'committed' && turn.state.legacyQueue !== key)
    )
      await writeState(turn, { ...turn.state, legacyQueue: key });
    if (turn.state.phase === 'committed')
      await enqueue(turn.db, turn.row.id, turn.state, 'legacy-queue');
    return true;
  });
}

/** Only explicitly marked handoffs touch the legacy queue. Never hold a
 * database transaction across Redis, authorization, or a successor start. */
export async function drainLegacyQueue(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  run: (scope: SteerQueueScope, workspaceId?: string) => Promise<unknown>,
) {
  const turn = await readTurn(db, deployment, turnId);
  const scope = conversation(turn);
  if (!scope || !turn.state.legacyQueue || turn.state.phase !== 'committed') return;
  await run(scope, turn.row.workspaceId ?? undefined);
}
