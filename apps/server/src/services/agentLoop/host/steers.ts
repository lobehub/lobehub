import type { AgentSenderMetadata } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import type { Steer } from '@/server/modules/AgentLoop/proto/signal_pb';
import { redisService } from '@/server/services/redis';
import type { HostStore } from '@/server/services/redis/loopHost';

import type { QueuedFollowUp } from '../../aiAgent/steerQueue';
import { unwrittenFollowUps } from '../../aiAgent/steerQueue/written';
import type { HostOperation } from './operation';

const keepMs = 7 * 24 * 60 * 60_000;
const key = (id: string) => `steer:${id}`;

/**
 * Called before a steer goes to Go. Go only takes its text. Should the turn end
 * without it, it is queued again with everything the composer sent.
 */
export const keepSteer = (store: HostStore, entry: QueuedFollowUp) =>
  store.set(key(entry.id), JSON.stringify(entry), keepMs);

/** A steer is only given to a turn with the same settings, so this is what was sent. */
function fromSteer(operation: HostOperation, steer: Steer): QueuedFollowUp {
  const { agentSender } = JSON.parse(steer.metadataJson || '{}') as {
    agentSender?: AgentSenderMetadata;
  };
  const { groupId, scope } = operation.appContext ?? {};
  return {
    agentSender,
    createdAt: Number(steer.sentAtMs),
    followUpMode: 'steer',
    id: steer.id,
    request: {
      agentId: operation.agentId ?? undefined,
      appContext: {
        groupId,
        scope: scope as never,
        threadId: operation.threadId,
        topicId: operation.topicId,
      },
      fileIds: steer.fileIds.length ? steer.fileIds : undefined,
      prompt: steer.text,
      trigger: operation.trigger as never,
    },
    userId: operation.userId,
  };
}

/** Puts the steers a turn did not use back into the public queue, first in line. */
export async function returnSteers(
  db: LobeChatDatabase,
  store: HostStore,
  operation: HostOperation,
  steers: Steer[],
) {
  const waiting = steers.filter((steer) => !steer.joinOnly);
  // Nobody types behind a child, and a deleted conversation has no queue.
  if (!waiting.length || !operation.topicId || operation.parentOperationId) return;

  const scope = {
    threadId: operation.threadId,
    topicId: operation.topicId,
    userId: operation.userId,
  };
  const entries = await Promise.all(
    waiting.map(async (steer) => {
      const kept = await store.get(key(steer.id));
      return kept ? (JSON.parse(kept) as QueuedFollowUp) : fromSteer(operation, steer);
    }),
  );
  await redisService.steerQueue.prepend(
    scope,
    await unwrittenFollowUps(db, scope, entries),
    operation.id,
  );
}
