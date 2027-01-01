import type { Steer } from '@lobechat/proto/agent-runtime/signal';
import type { AgentSenderMetadata, ExternalOriginMetadata } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';
import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';

import type { QueuedFollowUp } from '../../aiAgent/steerQueue';
import { confirmJoined, unwrittenFollowUps } from '../../aiAgent/steerQueue/written';
import type { HostOperation } from './operation';

export const steerKeptMs = 7 * 24 * 60 * 60_000;

/** Clients name their messages, so a name is only one message in one conversation of one user. */
type Conversation = Pick<HostOperation, 'topicId' | 'userId'> & { threadId?: string | null };
const key = ({ threadId, topicId, userId }: Conversation, id: string): HostKey =>
  `steer:kept:${JSON.stringify([userId, topicId, threadId || null, id])}`;

export interface GivenSteer {
  entry: QueuedFollowUp;
  turnId: string;
}

/**
 * Called before a steer goes to Go. Go only takes its text. Should the turn end
 * without it, it is queued again with everything the composer sent.
 */
export const keepSteer = (store: HostStore, conversation: Conversation, given: GivenSteer) =>
  store.set(key(conversation, given.entry.id), JSON.stringify(given), steerKeptMs);

export async function givenSteer(
  store: HostStore,
  conversation: Conversation,
  id: string,
): Promise<GivenSteer | undefined> {
  const kept = await store.get(key(conversation, id));
  return kept ? JSON.parse(kept) : undefined;
}

export const forgetSteer = (store: HostStore, conversation: Conversation, id: string) =>
  store.delete(key(conversation, id));

const returnedKey = (turnId: string): HostKey => `steer:returned:${turnId}`;

/**
 * Go shows what a turn left until all that follows its end is done. The queue
 * has it before that, and the user can take it out there.
 */
export const steersReturned = async (store: HostStore, turnId: string) =>
  (await store.get(returnedKey(turnId))) !== null;

/** A steer is only given to a turn with the same settings, so this is what was sent. */
export function fromSteer(operation: HostOperation, steer: Steer): QueuedFollowUp {
  const { agentSender, externalOrigin } = JSON.parse(steer.metadataJson || '{}') as {
    agentSender?: AgentSenderMetadata;
    externalOrigin?: ExternalOriginMetadata;
  };
  const { groupId, scope } = operation.appContext ?? {};
  return {
    agentSender,
    createdAt: Number(steer.sentAtMs),
    ...(externalOrigin && { externalOrigin }),
    followUpMode: 'steer',
    id: steer.id,
    ...(steer.joinOnly && { joinOnly: true as const }),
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

/** The follow-up a steer was made of. */
export const followUpOf = async (store: HostStore, operation: HostOperation, steer: Steer) =>
  (await givenSteer(store, operation, steer.id))?.entry ?? fromSteer(operation, steer);

/**
 * Puts the steers a turn did not use back into the public queue, first in line.
 * One that could only join this turn stays held by it, for whoever sent it.
 */
export async function returnSteers(
  db: LobeChatDatabase,
  store: HostStore,
  operation: HostOperation,
  steers: Steer[],
) {
  // Nobody types behind a child, and a deleted conversation has no queue.
  if (!operation.topicId || operation.parentOperationId) return;
  const scope = {
    threadId: operation.threadId,
    topicId: operation.topicId,
    userId: operation.userId,
  };
  await confirmJoined(db, scope, operation.createdAt);
  const entries = await Promise.all(steers.map((steer) => followUpOf(store, operation, steer)));
  await redisService.steerQueue.prepend(
    scope,
    await unwrittenFollowUps(db, scope, entries),
    operation.id,
  );
  if (steers.length) await store.set(returnedKey(operation.id), '1', steerKeptMs);
}
