import { runTimedSinkStage as runTimedStage } from '@lobechat/utils';
import { and, inArray, isNull } from 'drizzle-orm';
import pMap from 'p-map';

import { type CreateTopicParams, type ModelTimingContext, TopicModel } from '../../models/topic';
import { messages, type TopicItem } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { messageOwnership, type TopicRepositoryScope } from './scope';

/** Bounds the per-topic message re-parenting fan-out inside one transaction. */
const BATCH_CREATE_MESSAGE_UPDATE_CONCURRENCY = 5;

const topicModelFor = (scope: TopicRepositoryScope, db: LobeChatDatabase = scope.db) =>
  new TopicModel(db, scope.userId, scope.workspaceId);

/**
 * The one rule for binding existing messages to a topic being created: a new topic
 * adopts the blank conversation it was started from, and a message already living
 * in another topic is never moved out of it. A caller's id list can be stale (a
 * client bucket still rendering an earlier turn), so ownership of the topic is
 * decided here, not by the caller.
 */
const adoptUntopicedMessages = (
  db: LobeChatDatabase,
  scope: TopicRepositoryScope,
  topicId: string,
  messageIds: string[],
) =>
  db
    .update(messages)
    .set({ topicId })
    .where(
      and(messageOwnership(scope), inArray(messages.id, messageIds), isNull(messages.topicId)),
    );

/**
 * Creates a topic and, when `messages` is given, binds the untopiced ones to it
 * in the same transaction ({@link adoptUntopicedMessages}).
 *
 * Without messages this is a single-table insert ({@link TopicModel.create}) and
 * opens no transaction.
 */
export const createTopic = async (
  scope: TopicRepositoryScope,
  { messages: messageIds, ...params }: CreateTopicParams,
  id?: string,
  timing?: ModelTimingContext,
): Promise<TopicItem> => {
  if (!messageIds || messageIds.length === 0) {
    return topicModelFor(scope).create(params, id, timing);
  }

  return runTimedStage(
    timing,
    'db.topic.create.transaction',
    () =>
      scope.db.transaction(async (tx) => {
        const trx = tx as unknown as LobeChatDatabase;
        const topic = await topicModelFor(scope, trx).create(params, id, timing);

        await runTimedStage(
          timing,
          'db.topic.create.messages.updateTopic',
          () => adoptUntopicedMessages(trx, scope, topic.id, messageIds),
          { messageCount: messageIds.length },
        );

        return topic;
      }),
    {
      hasAgentId: !!params.agentId,
      hasGroupId: !!params.groupId,
      hasSessionId: !!params.sessionId,
      messageCount: messageIds.length,
    },
  );
};

/**
 * Batch-creates topics and binds each topic's untopiced `messages` to it, all in
 * one transaction.
 */
export const batchCreateTopics = async (
  scope: TopicRepositoryScope,
  topicParams: (CreateTopicParams & { id?: string })[],
) =>
  scope.db.transaction(async (tx) => {
    const trx = tx as unknown as LobeChatDatabase;
    const createdTopics = await topicModelFor(scope, trx).batchInsert(
      topicParams.map(({ messages: _messages, ...params }) => params),
    );

    await pMap(
      createdTopics,
      async (topic, index) => {
        const messageIds = topicParams[index].messages;
        if (messageIds && messageIds.length > 0) {
          await adoptUntopicedMessages(trx, scope, topic.id, messageIds);
        }
      },
      { concurrency: BATCH_CREATE_MESSAGE_UPDATE_CONCURRENCY },
    );

    return createdTopics;
  });
