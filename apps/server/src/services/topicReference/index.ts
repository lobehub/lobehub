import { messagesAfterSummary } from '@lobechat/context-engine';
import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { messages } from '@/database/schemas';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { canViewTopic } from '@/server/routers/lambda/_helpers/conversationResourceGuard';

/** Generated ids are alphanumerics joined by `_` (`tpc_…`); anything else is never matched. */
const TOPIC_ID_PATTERN = /^\w+$/;

export class TopicReferenceService {
  constructor(
    private db: LobeChatDatabase,
    private userId: string,
    private workspaceId?: string,
  ) {}

  /**
   * Find a topic the user may view by id from the current scope. A workspace run can still be
   * handed one of the user's personal topic ids, so a workspace miss retries the personal scope.
   * It never reaches another workspace or another user's personal topics.
   *
   * Workspace ownership matches every member's topics, so a workspace hit must also pass
   * `canViewTopic` — the topic's own visibility, then its agent / group. A topic the user may
   * not view reads as missing, so the answer never confirms that the id exists.
   */
  findTopic = async (topicId: string) => {
    const topic = await new TopicModel(this.db, this.userId, this.workspaceId).findOwnTopicById(
      topicId,
    );
    if (topic) {
      const viewable = await canViewTopic(
        { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
        topic,
      );
      return viewable ? topic : undefined;
    }
    if (!this.workspaceId) return topic;

    return new TopicModel(this.db, this.userId).findOwnTopicById(topicId);
  };

  /**
   * Whether `topicId` is the conversation `conversationTopicId` itself, or one a user message
   * in its main conversation names — as a bare id or inside a `<refer_topic>` tag,
   * markdown-escaped (`tpc\_…`)
   * or not. The id has to stand on its own: one that only starts a longer id does not count.
   */
  isNamedInConversation = async (conversationTopicId: string, topicId: string) => {
    if (topicId === conversationTopicId) return true;
    if (!TOPIC_ID_PATTERN.test(topicId)) return false;

    const escaped = topicId.replaceAll('_', String.raw`\\_`);
    const pattern = `(^|[^A-Za-z0-9_])(${topicId}|${escaped})([^A-Za-z0-9_]|$)`;
    const [named] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.topicId, conversationTopicId),
          eq(messages.role, 'user'),
          // Ingest persists agent-authored subagent prompts as `user` messages
          // in threads. They are not user authorization to read another topic.
          isNull(messages.threadId),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, messages),
          sql`${messages.content} ~ ${pattern}`,
        ),
      )
      .limit(1);

    return !!named;
  };

  getTopicContext = async ({ topicId }: { topicId: string }) => {
    if (!topicId) return { content: 'topicId is required', success: false };

    const topic = await this.findTopic(topicId);

    if (!topic) return { content: `Topic not found: ${topicId}`, success: false };

    const title = topic.title || 'Untitled';
    const summarizedAt = topic.metadata?.autoSummary?.summarizedAt;
    const summaryLines = topic.historySummary
      ? [`# Topic: ${title}`, '', '## Summary', topic.historySummary]
      : undefined;
    // Without a time there is no telling what the summary covers; show it alone.
    if (summaryLines && !summarizedAt) return { content: summaryLines.join('\n'), success: true };

    const messages = await new MessageModel(
      this.db,
      this.userId,
      topic.workspaceId ?? undefined,
    ).query({
      agentId: topic.agentId ?? undefined,
      groupId: topic.groupId ?? undefined,
      topicId,
    });

    // The background summary stops following a topic a day after it was created,
    // so a topic that kept going needs its newer messages next to the summary.
    const unread = summaryLines ? messagesAfterSummary(messages, summarizedAt) : messages;
    if (summaryLines && unread.length === 0)
      return { content: summaryLines.join('\n'), success: true };

    const lines = summaryLines
      ? [...summaryLines, '', '## Messages after the summary', '']
      : [`# Topic: ${title}`, '', '## Recent Messages', ''];
    for (const message of unread.slice(-30)) {
      const role =
        message.role === 'user'
          ? 'User'
          : message.role === 'assistant'
            ? 'Assistant'
            : message.role;
      const content = (message.content || '').trim();
      if (content) lines.push(`**${role}**: ${content}`, '');
    }

    return { content: lines.join('\n'), success: true };
  };
}
