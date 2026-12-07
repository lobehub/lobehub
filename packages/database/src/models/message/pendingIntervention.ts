import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '../../schemas';
import { MessageScope } from './scope';

export interface PendingInterventionRow {
  /** The agent the run's message belongs to; the conversation to open the approval in. */
  agentId: string | null;
  apiName: string | null;
  /** When the tool call was recorded, i.e. when the run started waiting on it. */
  createdAt: Date;
  identifier: string | null;
  messageId: string;
  topicId: string;
}

/**
 * Tool calls still waiting on a person (`plugin.intervention.status = pending`).
 * Every producer writes this one marker: the built-in runtime, Claude Code and the
 * other external agents, so a reader needs no per-runtime knowledge.
 *
 * Only the active turn counts: a topic continued after an abandoned approval keeps
 * that row `pending` forever, so a call whose parent assistant message has a newer
 * tool-calling assistant message after it in the same thread is history (a trailing text-only
 * reply does not end the turn, as in the runtime), the same rule the runtime applies when it
 * picks the pending batch.
 */
export class MessagePendingInterventionQueries extends MessageScope {
  listPendingInterventionsByTopicIds = async (
    topicIds: string[],
  ): Promise<PendingInterventionRow[]> => {
    if (topicIds.length === 0) return [];

    const rows = await this.db
      .select({
        agentId: messages.agentId,
        apiName: messagePlugins.apiName,
        createdAt: messages.createdAt,
        identifier: messagePlugins.identifier,
        messageId: messages.id,
        topicId: messages.topicId,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messagePlugins.id, messages.id))
      .where(
        and(
          inArray(messages.topicId, topicIds),
          sql`${messagePlugins.intervention}->>'status' = 'pending'`,
          // Written with literal aliases: drizzle renders an aliased table by alias alone,
          // which drops the `messages AS ...` a self-join needs.
          sql`(${messages.parentId} is null or not exists (
            select 1 from messages as parent_msg join messages as newer_msg
              on newer_msg.topic_id = parent_msg.topic_id
              and newer_msg.thread_id is not distinct from parent_msg.thread_id
              and newer_msg.role = 'assistant'
              and jsonb_typeof(newer_msg.tools) = 'array'
              and jsonb_array_length(newer_msg.tools) > 0
              and newer_msg.is_deleted is not true
              and newer_msg.created_at > parent_msg.created_at
            where parent_msg.id = ${messages.parentId}
          ))`,
          this.ownership(),
          this.pluginsOwnership(),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id));

    return rows.flatMap((row) => (row.topicId ? [{ ...row, topicId: row.topicId }] : []));
  };
}
