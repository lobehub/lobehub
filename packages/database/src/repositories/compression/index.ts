import type { CompressionGroupMetadata } from '@lobechat/types';
import { MessageGroupType } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { messageGroups, messages, topics } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { lacksGo } from '../../utils/agentEngine';
import { branchHead } from '../../utils/loopBranch';
import { notTrashed } from '../../utils/softDelete';
import { buildWorkspaceWhere } from '../../utils/workspace';

/**
 * A compression group the caller cannot act on in the conversation it named —
 * a request error, not a server fault:
 * - `unavailable`: no such compression group of the caller's in that topic
 *   (e.g. already cancelled);
 * - `foreign_conversation`: its messages live in another topic or thread.
 */
export class CompressionGroupScopeError extends Error {
  readonly reason: 'foreign_conversation' | 'unavailable';

  constructor(reason: CompressionGroupScopeError['reason'], message: string) {
    super(message);
    this.name = 'CompressionGroupScopeError';
    this.reason = reason;
  }
}

/** A turn of the Go engine is running on the messages to fold. */
export class CompressionBranchBusyError extends CompressionGroupScopeError {
  constructor() {
    super('unavailable', 'The conversation is unavailable or a turn is running in it');
    this.name = 'CompressionBranchBusyError';
  }
}

export interface CreateCompressionGroupParams {
  content: string;
  editorData?: any;
  /** Set by a caller that must know the id before the group exists. */
  id?: string;
  messageIds: string[];
  metadata: CompressionGroupMetadata;
  /** A running Go turn holds the history it was given, so nobody else may fold it. */
  requireIdleBranch?: boolean;
  sourceGroupIds?: string[];
  threadId?: string | null;
  topicId: string;
}

export interface FinalizeCompressionGroupParams {
  content: string;
  groupId: string;
  sourceGroupIds?: string[];
  threadId?: string | null;
  topicId: string;
}

export interface CompressionGroupResult {
  content: string | null;
  createdAt: Date;
  description: string | null;
  editorData: unknown;
  id: string;
  metadata: CompressionGroupMetadata | null;
  topicId: string | null;
  type: string | null;
}

const newestCreatedAt = (rows: { createdAt: Date }[]): Date | undefined =>
  rows.reduce<Date | undefined>(
    (newest, row) => (!newest || row.createdAt > newest ? row.createdAt : newest),
    undefined,
  );

/**
 * Compression Repository - handles message compression operations
 */
export class CompressionRepository {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  private groupsOwnership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, messageGroups);

  private messagesOwnership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, messages);

  private threadScope = (threadId?: string | null) =>
    threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId);

  /**
   * Lock and validate every dependency before changing any history.
   * Returns the newest `createdAt` among the groups' members.
   */
  private async assertGroupScope(
    tx: Pick<LobeChatDatabase, 'select'>,
    ids: string[],
    scope: { threadId?: string | null; topicId?: string },
    requireMembers = false,
  ): Promise<Date | undefined> {
    if (!ids.length) return undefined;
    const groups = await tx
      .select({ id: messageGroups.id })
      .from(messageGroups)
      .where(
        and(
          this.groupsOwnership(),
          inArray(messageGroups.id, ids),
          scope.topicId ? eq(messageGroups.topicId, scope.topicId) : undefined,
          eq(messageGroups.type, MessageGroupType.Compression),
        ),
      )
      .orderBy(messageGroups.id)
      .for('update');
    if (groups.length !== ids.length)
      throw new CompressionGroupScopeError(
        'unavailable',
        'Compression source group is unavailable',
      );
    const members = await tx
      .select({
        createdAt: messages.createdAt,
        id: messages.id,
        threadId: messages.threadId,
        topicId: messages.topicId,
        messageGroupId: messages.messageGroupId,
      })
      .from(messages)
      .where(and(this.messagesOwnership(), inArray(messages.messageGroupId, ids)))
      .for('update');
    if (
      members.some(
        (message) =>
          (scope.topicId && message.topicId !== scope.topicId) ||
          (message.threadId ?? null) !== (scope.threadId ?? null),
      ) ||
      (requireMembers &&
        ids.some((id) => !members.some((message) => message.messageGroupId === id)))
    )
      throw new CompressionGroupScopeError(
        'foreign_conversation',
        'Compression source group belongs to another conversation',
      );
    return newestCreatedAt(members);
  }

  /**
   * Create a compression group and mark messages as compressed
   */
  async createCompressionGroup(params: CreateCompressionGroupParams): Promise<string> {
    const { topicId, content, editorData, messageIds, metadata } = params;

    const selectedIds = [...new Set(messageIds)];
    const selection = and(
      this.messagesOwnership(),
      eq(messages.topicId, topicId),
      this.threadScope(params.threadId),
      inArray(messages.id, selectedIds),
      notTrashed(messages.isDeleted),
    );
    return this.db.transaction(async (tx) => {
      if (params.requireIdleBranch) {
        const owner = { userId: this.userId, workspaceId: this.workspaceId };
        const branch = await branchHead(tx, owner, topicId, params.threadId, true);
        if (branch === undefined || branch?.activeTurnId) throw new CompressionBranchBusyError();
      }
      // A merge without new messages still takes over the source groups' members.
      let newestMemberCreatedAt = await this.assertGroupScope(
        tx,
        [...new Set(params.sourceGroupIds ?? [])],
        params,
        true,
      );
      if (selectedIds.length) {
        const selected = await tx
          .select({
            createdAt: messages.createdAt,
            id: messages.id,
            messageGroupId: messages.messageGroupId,
          })
          .from(messages)
          .where(selection)
          .for('update');
        if (
          selected.length !== selectedIds.length ||
          selected.some((message) => message.messageGroupId)
        )
          throw new Error('Compression selection is unavailable or already grouped');
        newestMemberCreatedAt = newestCreatedAt([
          ...selected,
          ...(newestMemberCreatedAt ? [{ createdAt: newestMemberCreatedAt }] : []),
        ]);
      }
      const [group] = await tx
        .insert(messageGroups)
        .values({
          ...(params.id && { id: params.id }),
          content,
          // Date the group where its members sit in the conversation, not when it
          // was created. Readers place the group node by `createdAt`, and a
          // compaction can keep newer rows verbatim after it; a creation-time date
          // would put the summary after them and make the newest row look like
          // the summarized history, so a new turn would branch off it.
          ...(newestMemberCreatedAt && { createdAt: newestMemberCreatedAt }),
          description: JSON.stringify(metadata),
          editorData,
          // The `metadata` column is what message reads attach to the group node
          // (`description` holds the full creation metadata), so copy the fields
          // later readers need there.
          ...((metadata?.withheldDocumentReads?.length || metadata?.resources) && {
            metadata: {
              ...(metadata.resources && { resources: metadata.resources }),
              ...(metadata.withheldDocumentReads?.length && {
                withheldDocumentReads: metadata.withheldDocumentReads,
              }),
            },
          }),
          topicId,
          type: MessageGroupType.Compression,
          userId: this.userId,
          workspaceId: this.workspaceId ?? null,
        })
        .returning({ id: messageGroups.id });
      if (selectedIds.length)
        await tx
          .update(messages)
          .set({ messageGroupId: group.id })
          .where(and(selection, isNull(messages.messageGroupId)));
      return group.id;
    });
  }

  /**
   * Get all compression groups for a topic
   */
  async getCompressionGroups(topicId: string): Promise<CompressionGroupResult[]> {
    const groups = await this.db
      .select()
      .from(messageGroups)
      .where(
        and(
          this.groupsOwnership(),
          eq(messageGroups.topicId, topicId),
          eq(messageGroups.type, MessageGroupType.Compression),
        ),
      )
      .orderBy(messageGroups.createdAt);

    // Parse description field as metadata
    return groups.map((group) => ({
      ...group,
      metadata: group.description ? JSON.parse(group.description) : null,
    })) as unknown as CompressionGroupResult[];
  }

  /**
   * Get the latest compression group for a topic
   */
  async getLatestCompressionGroup(topicId: string): Promise<CompressionGroupResult | null> {
    const groups = await this.getCompressionGroups(topicId);
    return groups.length > 0 ? groups.at(-1)! : null;
  }

  /**
   * Update compression group content
   */
  async updateCompressionContent(
    groupId: string,
    content: string,
    metadata?: Partial<CompressionGroupMetadata>,
  ): Promise<void> {
    const updateData: Record<string, unknown> = {
      content,
      updatedAt: new Date(),
    };

    if (metadata) {
      // Need to merge with existing metadata
      const existing = await this.db
        .select({ description: messageGroups.description })
        .from(messageGroups)
        .where(and(eq(messageGroups.id, groupId), this.groupsOwnership()));

      const existingMetadata = existing[0]?.description ? JSON.parse(existing[0].description) : {};
      updateData.description = JSON.stringify({ ...existingMetadata, ...metadata });
    }

    await this.db
      .update(messageGroups)
      .set(updateData)
      .where(and(eq(messageGroups.id, groupId), this.groupsOwnership()));
  }

  /**
   * Finalize a new compression group and atomically supersede prior groups.
   * Source messages move before their old groups are deleted so the cascade
   * never removes conversation history.
   */
  /** @returns whether the conversation belongs to the Go engine */
  async finalizeCompressionGroup(params: FinalizeCompressionGroupParams): Promise<boolean> {
    const { content, groupId, topicId } = params;
    if (!content.trim()) throw new Error('Compression summary is empty');
    const requestedSourceGroupIds = [
      ...new Set((params.sourceGroupIds ?? []).filter((id) => id !== groupId)),
    ];

    return this.db.transaction(async (trx) => {
      await this.assertGroupScope(trx, [groupId, ...requestedSourceGroupIds].sort(), params);
      const finalizedGroups = await trx
        .update(messageGroups)
        .set({ content, updatedAt: new Date() })
        .where(
          and(
            eq(messageGroups.id, groupId),
            eq(messageGroups.topicId, topicId),
            eq(messageGroups.type, MessageGroupType.Compression),
            this.groupsOwnership(),
          ),
        )
        .returning({
          id: messageGroups.id,
          onGo: sql<boolean>`coalesce((select ${topics.metadata}->>'harness' from ${topics}
            where ${topics.id} = ${messageGroups.topicId}) = 'go-v1', false)`,
        });

      if (finalizedGroups.length === 0) {
        throw new Error(`Compression group not found: ${groupId}`);
      }

      const onGo = finalizedGroups[0].onGo && !lacksGo();
      if (requestedSourceGroupIds.length === 0) return onGo;

      const sourceGroups = await trx
        .select({ id: messageGroups.id })
        .from(messageGroups)
        .where(
          and(
            inArray(messageGroups.id, requestedSourceGroupIds),
            eq(messageGroups.topicId, topicId),
            eq(messageGroups.type, MessageGroupType.Compression),
            this.groupsOwnership(),
          ),
        );
      const sourceGroupIds = sourceGroups.map((group) => group.id);

      if (sourceGroupIds.length !== requestedSourceGroupIds.length)
        throw new Error('Compression source group is unavailable');

      await trx
        .update(messages)
        .set({ messageGroupId: groupId })
        .where(
          and(
            this.messagesOwnership(),
            eq(messages.topicId, topicId),
            inArray(messages.messageGroupId, sourceGroupIds),
          ),
        );

      await trx
        .delete(messageGroups)
        .where(and(this.groupsOwnership(), inArray(messageGroups.id, sourceGroupIds)));
      return onGo;
    });
  }

  /**
   * Update compression group metadata (UI state like expanded)
   */
  async updateMetadata(
    groupId: string,
    metadata: Partial<CompressionGroupMetadata>,
  ): Promise<void> {
    // Get existing metadata and merge
    const existing = await this.db
      .select({ metadata: messageGroups.metadata })
      .from(messageGroups)
      .where(and(eq(messageGroups.id, groupId), this.groupsOwnership()));

    const existingData = (existing[0]?.metadata as Record<string, unknown>) || {};
    const newMetadata = { ...existingData, ...metadata };

    await this.db
      .update(messageGroups)
      .set({ metadata: newMetadata, updatedAt: new Date() })
      .where(and(eq(messageGroups.id, groupId), this.groupsOwnership()));
  }

  /**
   * Mark messages as compressed by associating them with a compression group
   */
  async markMessagesAsCompressed(messageIds: string[], groupId: string): Promise<void> {
    if (messageIds.length === 0) return;

    await this.db
      .update(messages)
      .set({ messageGroupId: groupId })
      .where(and(this.messagesOwnership(), inArray(messages.id, messageIds)));
  }

  /**
   * Unmark messages from compression (remove from compression group)
   */
  async unmarkMessagesFromCompression(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;

    await this.db
      .update(messages)
      .set({ messageGroupId: null })
      .where(and(this.messagesOwnership(), inArray(messages.id, messageIds)));
  }

  /**
   * Toggle pin status for a message
   */
  async toggleMessagePin(messageId: string, pinned: boolean): Promise<void> {
    // Get current metadata
    const [message] = await this.db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(and(eq(messages.id, messageId), this.messagesOwnership()));

    if (!message) return;

    const currentMetadata = (message.metadata as Record<string, unknown>) || {};
    const newMetadata = { ...currentMetadata, pinned };

    await this.db
      .update(messages)
      .set({ metadata: newMetadata })
      .where(and(eq(messages.id, messageId), this.messagesOwnership()));
  }

  /**
   * Get messages that are not compressed (for sending to LLM)
   */
  async getUncompressedMessages(topicId: string) {
    return this.db
      .select()
      .from(messages)
      .where(
        and(
          this.messagesOwnership(),
          eq(messages.topicId, topicId),
          isNull(messages.messageGroupId),
        ),
      )
      .orderBy(messages.createdAt);
  }

  /**
   * Get compressed messages for a specific compression group
   */
  async getCompressedMessages(groupId: string) {
    return this.db
      .select()
      .from(messages)
      .where(and(this.messagesOwnership(), eq(messages.messageGroupId, groupId)))
      .orderBy(messages.createdAt);
  }

  /**
   * Delete a compression group and unmark all associated messages
   */
  async deleteCompressionGroup(
    groupId: string,
    scope: { threadId?: string | null; topicId?: string } = {},
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertGroupScope(tx, [groupId], scope);
      await tx
        .update(messages)
        .set({ messageGroupId: null })
        .where(and(this.messagesOwnership(), eq(messages.messageGroupId, groupId)));

      // 2. Delete the group
      await tx
        .delete(messageGroups)
        .where(and(eq(messageGroups.id, groupId), this.groupsOwnership()));
    });
  }
}
