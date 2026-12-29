import { and, eq, sql } from 'drizzle-orm';

import type { CreateTopicParams, ModelTimingContext } from '../../models/topic';
import { agentOperations, messages, topics } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { copyMessagesInDatabase } from '../../utils/copyMessagesInDatabase';
import { idGenerator } from '../../utils/idGenerator';
import { legacyOperation } from '../../utils/operationSource';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import {
  pruneCopiedGroups,
  readCopyRows,
  readCopySource,
  selectAncestors,
  selectPrefix,
} from './copyScope';
import { batchCreateTopics, createTopic } from './create';
import { duplicateTopic } from './duplicate';
import { batchMoveToAgent } from './move';
import { topicOwnership, type TopicRepositoryScope } from './scope';

/**
 * Owns atomic writes spanning a topic and related conversation rows or run records.
 *
 * Use when:
 * - Edit/resend must create a topic and message ancestry together.
 * - Cancelling a queued first send must retire both its schedule and its operation.
 *
 * Expects:
 * - The caller's database and workspace scope.
 *
 * Returns:
 * - Scoped conversation operations with transaction-wide rollback.
 *
 * Call stack:
 *
 * topicRouter.branchTopicAtMessage
 *   -> TopicRepository.branchAtMessage
 *     -> {@link copyMessagesInDatabase}
 */
export class TopicRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  private get scope(): TopicRepositoryScope {
    return { db: this.db, userId: this.userId, workspaceId: this.workspaceId };
  }

  /**
   * Creates a topic, re-parenting the given `messages` onto it atomically.
   *
   * Call stack:
   *
   * aiChatRouter.sendMessageInServer / topicRouter.createTopic
   *   -> TopicRepository.create
   *     -> TopicModel.create (+ messages.topicId update in the same transaction)
   */
  create = (params: CreateTopicParams, id?: string, timing?: ModelTimingContext) =>
    createTopic(this.scope, params, id, timing);

  /** Batch-creates topics, re-parenting each topic's `messages` atomically. */
  batchCreate = (topicParams: (CreateTopicParams & { id?: string })[]) =>
    batchCreateTopics(this.scope, topicParams);

  /** Copies a topic and its messages (or a fork prefix) into a new topic atomically. */
  duplicate = (
    topicId: string,
    newTitle?: string,
    options?: { followAgentEngine?: boolean; upToMessageId?: string },
  ) => duplicateTopic(this.scope, topicId, newTitle, options);

  /** Moves topics with their messages and threads to another owned agent atomically. */
  batchMoveToAgent = (topicIds: string[], targetAgentId: string) =>
    batchMoveToAgent(this.scope, topicIds, targetAgentId);

  /** Withdraw a queued worktree send while preserving the conversation and its user message. */
  cancelWorktreeStart = async (id: string) =>
    this.db.transaction(async (tx) => {
      const ownedTopic = and(eq(topics.id, id), eq(topics.userId, this.userId), this.ownership());
      const [row] = await tx
        .select({ metadata: topics.metadata, status: topics.status })
        .from(topics)
        .where(ownedTopic)
        .for('update');

      const run = row?.metadata?.scheduledRun;
      if (row?.status !== 'scheduled' || run?.kind !== 'worktree_start')
        return 'unchanged' as const;
      // A worker holding a claim may already be touching Git or starting the agent.
      if (run.claim) return 'busy' as const;

      await tx
        .update(agentOperations)
        .set({ completedAt: new Date(), completionReason: 'interrupted', status: 'interrupted' })
        .where(
          and(
            eq(agentOperations.id, run.operationId),
            eq(agentOperations.topicId, id),
            eq(agentOperations.userId, this.userId),
            eq(agentOperations.status, 'idle'),
            legacyOperation(),
          ),
        );
      await tx
        .update(topics)
        .set({ metadata: { ...row.metadata, scheduledRun: null }, status: 'active' })
        .where(ownedTopic);
      return 'cancelled' as const;
    });

  private ownership = () => topicOwnership(this.scope);

  /**
   * Copies the conversation that leads up to one user message into a new
   * topic, ending at that message with replacement content: edit-and-resend
   * for runtimes whose native history cannot be rewound (Codex).
   *
   * The branch holds the message's ancestor chain plus every tool result of
   * the assistants on it; later turns and sibling branches stay behind, and
   * the source topic is untouched. The topic keeps its owner, project and run
   * configuration but none of the source's native session state, so the next
   * run starts a fresh session. One transaction: a failure leaves nothing.
   *
   * Use when:
   * - Editing a Codex user message starts a fresh topic and native session.
   *
   * Expects:
   * - An authorized source topic and a user-message boundary in that topic.
   *
   * Returns:
   * - The new topic and edited message, or undefined for an inaccessible boundary.
   *
   * Call stack:
   *
   * topicRouter.branchTopicAtMessage
   *   -> TopicRepository.branchAtMessage
   *     -> {@link copyMessagesInDatabase}
   */
  branchAtMessage = async (
    topicId: string,
    messageId: string,
    edit: {
      content: string;
      editorData?: Record<string, unknown> | null;
      followAgentEngine?: boolean;
      title?: string;
    },
  ) => {
    return this.db.transaction(async (tx) => {
      const origin = await readCopySource(tx, this.scope, topicId, edit.followAgentEngine);
      if (!origin) return;
      const { topic: source, metadata } = origin;

      const toGo = metadata.harness === 'go-v1';
      const rows = await readCopyRows(tx, this.scope, topicId, toGo);
      if (!rows.some((row) => row.id === messageId && row.role === 'user')) return;
      const keep = toGo ? selectPrefix(rows, messageId) : selectAncestors(rows, messageId);

      // Marks the copy so only this topic's fresh local run replays its history.
      metadata.editedFrom = { messageId, topicId };
      const [branch] = await tx
        .insert(topics)
        .values(
          buildWorkspacePayload(
            { userId: this.userId, workspaceId: this.workspaceId },
            {
              agentId: source.agentId,
              groupId: source.groupId,
              id: idGenerator('topics'),
              metadata,
              model: source.model,
              projectId: source.projectId,
              projectWorkingDirectoryId: source.projectWorkingDirectoryId,
              provider: source.provider,
              sessionId: source.sessionId,
              // A copy of a private conversation is no more visible than its source.
              visibility: source.visibility,
              title: edit.title || source.title,
            },
          ),
        )
        .returning();

      const messageIdPairs = [...keep].map(
        (id) => [id, idGenerator('messages')] as [string, string],
      );
      await copyMessagesInDatabase({
        agentIdExpr: sql`${messages.agentId}`,
        childScope: (table) =>
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, table),
        executor: tx,
        goTopicIds: toGo || source.metadata?.harness === 'go-v1' ? [topicId] : undefined,
        groupId: source.groupId,
        messageIdPairs,
        targetIdExpr: sql`${messages.targetId}`,
        targetUserId: this.userId,
        targetWorkspaceId: this.workspaceId ?? null,
        // Thread rows on the chain join the branch's main conversation.
        threadIdPairs: [],
        topicIdPairs: [[topicId, branch.id]],
      });
      await pruneCopiedGroups(tx, branch.id);

      const branchMessageId = messageIdPairs.find(([sourceId]) => sourceId === messageId)![1];
      await tx
        .update(messages)
        .set({
          content: edit.content,
          ...(edit.editorData !== undefined && { editorData: edit.editorData }),
        })
        .where(eq(messages.id, branchMessageId));

      return { messageId: branchMessageId, topic: branch };
    });
  };
}
