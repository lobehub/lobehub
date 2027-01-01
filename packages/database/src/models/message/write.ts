import type {
  CreateMessageParams,
  DBMessageItem,
  ModelUsage,
  NewMessageQueryParams,
  UpdateMessageParams,
} from '@lobechat/types';
import { runTimedSinkStage as runTimedStage } from '@lobechat/utils';
import {
  classifyToolCallId,
  isIndexRowSizeError,
  ToolCallIdTooLongError,
} from '@lobechat/utils/toolCallIdIssue';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';

import { clampToolIdentifier } from '@/utils/clampToolIdentifier';
import { merge } from '@/utils/merge';
import { sanitizeCheckedNullBytes, sanitizeNullBytes } from '@/utils/sanitizeNullBytes';

import { bindFileRef } from '../../repositories/fileRef';
import {
  messagePlugins,
  messageQueries,
  messageQueryChunks,
  messages,
  messagesFiles,
  topics,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { storedObject } from '../../utils/jsonObject';
import { notShareVisitorTopic } from '../../utils/shareVisitor';
import { preserveTurnFields, withoutTurnFields } from '../../utils/turnMessageMetadata';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import { recomputeTopicUsage } from '../topicUsage';
import { MessageScope } from './scope';
import type { ModelTimingContext } from './types';

interface CreateUserAndAssistantMessagesParams {
  assistantMessage: CreateMessageParams;
  userMessage: CreateMessageParams;
}

interface CreateUserAndAssistantMessagesOptions {
  /**
   * Ids minted by the caller (the client) for the pair. Either side may be
   * omitted, in which case this model mints that one — an older client that
   * sends no ids keeps working unchanged.
   *
   * Honouring a caller-supplied id is what lets the UI render the pair under
   * its final ids immediately, instead of showing placeholders and re-keying
   * them once this insert returns.
   */
  ids?: {
    assistantMessageId?: string;
    userMessageId?: string;
  };
  timing?: ModelTimingContext;
}

interface CreateMessageInsertParams {
  createdAt?: CreateMessageParams['createdAt'];
  fromModel?: CreateMessageParams['model'];
  fromProvider?: CreateMessageParams['provider'];
  message: Omit<
    CreateMessageParams,
    | 'createdAt'
    | 'fileChunks'
    | 'files'
    | 'model'
    | 'plugin'
    | 'pluginIntervention'
    | 'pluginState'
    | 'provider'
    | 'ragQueryId'
    | 'updatedAt'
  >;
  updatedAt?: CreateMessageParams['updatedAt'];
}

interface CreateMessageRelationParams {
  fileChunks?: CreateMessageParams['fileChunks'];
  files?: CreateMessageParams['files'];
  plugin?: CreateMessageParams['plugin'];
  pluginError?: CreateMessageParams['pluginError'];
  pluginIntervention?: CreateMessageParams['pluginIntervention'];
  pluginState?: CreateMessageParams['pluginState'];
  ragQueryId?: CreateMessageParams['ragQueryId'];
}

interface SplitCreateMessageParams {
  insert: CreateMessageInsertParams;
  relations: CreateMessageRelationParams;
}

/** The fields that hold what a person, a model or a tool wrote. */
const WRITTEN_FIELDS = [
  'content',
  'editorData',
  'error',
  'metadata',
  'reasoning',
  'search',
  'summary',
  'tools',
  'usage',
] as const;

/**
 * Strips the null bytes that PostgreSQL rejects in text and jsonb. Only what was
 * written is cleaned: access was checked against the ids and the field names as
 * they came, so neither may become another one here.
 */
const withoutNullBytes = <T extends object>(message: T): T => {
  const cleaned = { ...message } as Record<string, unknown>;
  for (const field of WRITTEN_FIELDS)
    if (field in cleaned) cleaned[field] = sanitizeCheckedNullBytes(cleaned[field]);
  return cleaned as T;
};

export class MessageWriteMutations extends MessageScope {
  private commitConversationMode = async (trx: Transaction, message: CreateMessageParams) => {
    const requestedMode = message.metadata?.conversationMode;
    if (message.role !== 'user' || !message.topicId || !requestedMode) return;
    if (requestedMode !== 'agent') {
      message.metadata = { ...message.metadata, conversationMode: 'agent' };
    }
    const scope = and(
      eq(topics.id, message.topicId),
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, topics),
      this.includeShareVisitor ? undefined : notShareVisitorTopic(),
    );
    const [topic] = await trx
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(scope)
      .for('update');
    if (!topic) throw new Error('Conversation topic is unavailable');
    if (topic.metadata?.conversationMode !== 'agent') {
      await trx
        .update(topics)
        .set({
          metadata: sql`${storedObject(topics.metadata)} || '{"conversationMode":"agent"}'::jsonb`,
        })
        .where(scope);
    }
  };
  /**
   * Row-lock message roots in id order (`SELECT … FOR UPDATE`) and return
   * their content. Only meaningful on a transaction-bound instance; used by the
   * human-approval unit of work in `MessageApprovalRepo`.
   */
  lockContentForUpdate = async (ids: string[]) =>
    this.db
      .select({ content: messages.content, id: messages.id })
      .from(messages)
      .where(and(inArray(messages.id, ids), this.ownership()))
      .orderBy(messages.id)
      .for('update');

  /** Replace one message's content. Returns `false` when it is outside this scope. */
  updateContent = async (id: string, content: string): Promise<boolean> => {
    const [updated] = await this.db
      .update(messages)
      .set({ content: sanitizeCheckedNullBytes(content) })
      .where(and(eq(messages.id, id), this.ownership()))
      .returning({ id: messages.id });
    return Boolean(updated);
  };

  private splitCreateMessageParams = ({
    fileChunks,
    files,
    model: fromModel,
    plugin,
    pluginError,
    pluginIntervention,
    pluginState,
    provider: fromProvider,
    ragQueryId,
    updatedAt,
    createdAt,
    ...message
  }: CreateMessageParams): SplitCreateMessageParams => ({
    insert: {
      createdAt,
      fromModel,
      fromProvider,
      message,
      updatedAt,
    },
    relations: {
      fileChunks,
      files,
      plugin,
      pluginError,
      pluginIntervention,
      pluginState,
      ragQueryId,
    },
  });

  private buildMessageInsertValue = (
    { createdAt, fromModel, fromProvider, message, updatedAt }: CreateMessageInsertParams,
    id: string,
    queuedEntryIds?: string[],
  ) => {
    // Ensure group message does not populate sessionId
    const normalizedMessage = withoutNullBytes(
      message.groupId ? { ...message, sessionId: null } : message,
    );
    const { usage: legacyUsage, ...metadata } = withoutTurnFields(
      (normalizedMessage.metadata as Record<string, any> | undefined) || {},
    );

    // A receipt may only be supplied by the host as a separate argument.
    // It is never accepted from the message payload itself.
    if (message.role === 'user' && queuedEntryIds?.length) metadata.turnLink = { queuedEntryIds };
    return buildWorkspacePayload(
      { userId: this.userId, workspaceId: this.workspaceId },
      {
        ...normalizedMessage,
        // TODO: remove this when the client is updated
        createdAt: createdAt ? new Date(createdAt) : undefined,
        id,
        metadata: normalizedMessage.metadata || metadata.turnLink ? metadata : undefined,
        model: fromModel,
        provider: fromProvider,
        updatedAt: updatedAt ? new Date(updatedAt) : undefined,
        // Promote token usage into the dedicated `usage` column, preferring a
        // top-level `usage` over the legacy `metadata.usage`.
        usage: normalizedMessage.usage ?? (legacyUsage as ModelUsage | undefined),
      },
    );
  };

  private insertMessageRelationsInTransaction = async (
    trx: Transaction,
    {
      fileChunks,
      files,
      plugin,
      pluginError,
      pluginIntervention,
      pluginState,
      ragQueryId,
    }: CreateMessageRelationParams,
    message: CreateMessageInsertParams['message'],
    id: string,
    timing?: ModelTimingContext,
    timingPrefix: string = 'db.message.create',
  ): Promise<void> => {
    // Insert the plugin data if the message is a tool
    if (message.role === 'tool') {
      await runTimedStage(timing, `${timingPrefix}.plugin.insert`, async () => {
        try {
          await trx.insert(messagePlugins).values({
            apiName: clampToolIdentifier(sanitizeNullBytes(plugin?.apiName)),
            arguments: sanitizeNullBytes(plugin?.arguments),
            // A tool that fails on its first write only has pluginError to explain
            // itself; without it the model reads an empty tool result.
            error: sanitizeNullBytes(pluginError),
            id,
            identifier: clampToolIdentifier(sanitizeNullBytes(plugin?.identifier)),
            intervention: sanitizeCheckedNullBytes(pluginIntervention),
            state: sanitizeNullBytes(pluginState),
            toolCallId: message.tool_call_id,
            type: plugin?.type,
            userId: this.userId,
            workspaceId: this.workspaceId ?? null,
          });
        } catch (error) {
          // An id too long for `message_plugins_tool_call_id_idx` fails the same
          // way on every retry; name the cause so the caller can answer 400 with
          // advice instead of a generic 500.
          if (classifyToolCallId(message.tool_call_id) && isIndexRowSizeError(error)) {
            throw new ToolCallIdTooLongError(message.tool_call_id!, { cause: error });
          }
          throw error;
        }
      });
    }

    if (files && files.length > 0) {
      await runTimedStage(
        timing,
        `${timingPrefix}.files.insert`,
        () =>
          trx.insert(messagesFiles).values(
            files.map((file) => ({
              fileId: file,
              messageId: id,
              userId: this.userId,
              workspaceId: this.workspaceId ?? null,
            })),
          ),
        { fileCount: files.length },
      );
      await bindFileRef(trx, {
        fileIds: files,
        ref: { id, type: 'message' },
        userId: this.userId,
      });
    }

    if (fileChunks && fileChunks.length > 0 && ragQueryId) {
      await runTimedStage(
        timing,
        `${timingPrefix}.fileChunks.insert`,
        () =>
          trx.insert(messageQueryChunks).values(
            fileChunks.map((chunk) => ({
              chunkId: chunk.id,
              messageId: id,
              queryId: ragQueryId,
              similarity: chunk.similarity?.toString(),
              userId: this.userId,
              workspaceId: this.workspaceId ?? null,
            })),
          ),
        { chunkCount: fileChunks.length },
      );
    }
  };

  private createInTransaction = async (
    trx: Transaction,
    params: CreateMessageParams,
    id: string,
    timing?: ModelTimingContext,
    timingPrefix: string = 'db.message.create',
    queuedEntryIds?: string[],
  ): Promise<DBMessageItem> => {
    await this.commitConversationMode(trx, params);
    const { insert, relations } = this.splitCreateMessageParams(params);

    const [item] = (await runTimedStage(
      timing,
      `${timingPrefix}.messages.insert`,
      () =>
        trx
          .insert(messages)
          .values(this.buildMessageInsertValue(insert, id, queuedEntryIds))
          .returning(),
      {
        hasGroupId: !!insert.message.groupId,
        hasTopicId: !!insert.message.topicId,
        role: insert.message.role,
      },
    )) as DBMessageItem[];

    await this.insertMessageRelationsInTransaction(
      trx,
      relations,
      insert.message,
      id,
      timing,
      timingPrefix,
    );

    return item;
  };

  create = async (
    params: CreateMessageParams,
    id: string = this.genId(),
    timing?: ModelTimingContext,
    queuedEntryIds?: string[],
  ): Promise<DBMessageItem> => {
    return runTimedStage(
      timing,
      'db.message.create.transaction',
      () =>
        this.db.transaction(async (trx) => {
          const item = await this.createInTransaction(
            trx,
            params,
            id,
            timing,
            'db.message.create',
            queuedEntryIds,
          );

          return item;
        }),
      {
        fileChunkCount: params.fileChunks?.length ?? 0,
        fileCount: params.files?.length ?? 0,
        hasTopicId: !!params.topicId,
        role: params.role,
      },
    );
  };

  createUserAndAssistantMessages = async (
    { userMessage, assistantMessage }: CreateUserAndAssistantMessagesParams,
    { ids, timing }: CreateUserAndAssistantMessagesOptions = {},
  ): Promise<{ assistantMessage: DBMessageItem; userMessage: DBMessageItem }> => {
    const userMessageId = ids?.userMessageId ?? this.genId();
    const assistantMessageId = ids?.assistantMessageId ?? this.genId();
    const createdAt = Date.now();
    const defaultUserCreatedAt = createdAt;
    const defaultAssistantCreatedAt = createdAt + 1;
    const userMessageWithTimestamp = {
      ...userMessage,
      createdAt: userMessage.createdAt ?? defaultUserCreatedAt,
      updatedAt:
        userMessage.updatedAt ?? (userMessage.createdAt ? undefined : defaultUserCreatedAt),
    };
    const assistantMessageWithParent = {
      ...assistantMessage,
      createdAt: assistantMessage.createdAt ?? defaultAssistantCreatedAt,
      parentId: userMessageId,
      updatedAt:
        assistantMessage.updatedAt ??
        (assistantMessage.createdAt ? undefined : defaultAssistantCreatedAt),
    };
    const topicIds = [
      ...new Set([userMessage.topicId, assistantMessage.topicId].filter(Boolean) as string[]),
    ];

    return runTimedStage(
      timing,
      'db.message.createUserAndAssistant.transaction',
      () =>
        this.db.transaction(async (trx) => {
          await this.commitConversationMode(trx, userMessage);
          const userPayload = this.splitCreateMessageParams(userMessageWithTimestamp);
          const assistantPayload = this.splitCreateMessageParams(assistantMessageWithParent);
          const insertedMessages = (await runTimedStage(
            timing,
            'db.message.createUserAndAssistant.messages.insert',
            () =>
              trx
                .insert(messages)
                .values([
                  this.buildMessageInsertValue(userPayload.insert, userMessageId),
                  this.buildMessageInsertValue(assistantPayload.insert, assistantMessageId),
                ])
                .returning(),
            { hasTopicId: topicIds.length > 0, messageCount: 2 },
          )) as DBMessageItem[];
          const messageMap = new Map(insertedMessages.map((message) => [message.id, message]));

          await this.insertMessageRelationsInTransaction(
            trx,
            userPayload.relations,
            userPayload.insert.message,
            userMessageId,
            timing,
            'db.message.createUserAndAssistant.user',
          );
          await this.insertMessageRelationsInTransaction(
            trx,
            assistantPayload.relations,
            assistantPayload.insert.message,
            assistantMessageId,
            timing,
            'db.message.createUserAndAssistant.assistant',
          );

          const userMessageItem = messageMap.get(userMessageId);
          const assistantMessageItem = messageMap.get(assistantMessageId);

          if (!userMessageItem || !assistantMessageItem) {
            throw new Error('Failed to create user and assistant messages');
          }

          return { assistantMessage: assistantMessageItem, userMessage: userMessageItem };
        }),
      {
        assistantFileCount: assistantMessage.files?.length ?? 0,
        hasTopicId: topicIds.length > 0,
        userFileCount: userMessage.files?.length ?? 0,
      },
    );
  };

  batchCreate = async (newMessages: DBMessageItem[]) => {
    const messagesToInsert = newMessages.map((m) => {
      const sanitized = withoutNullBytes(m);
      return buildWorkspacePayload(
        { userId: this.userId, workspaceId: this.workspaceId },
        // TODO: need a better way to handle this
        {
          ...sanitized,
          metadata: sanitized.metadata && withoutTurnFields(sanitized.metadata),
          role: sanitized.role as any,
        },
      );
    });

    return this.db.transaction(async (trx) => {
      const result = await trx.insert(messages).values(messagesToInsert);

      return result;
    });
  };

  createMessageQuery = async (params: NewMessageQueryParams) => {
    const result = await this.db
      .insert(messageQueries)
      .values({
        ...params,
        rewriteQuery: sanitizeCheckedNullBytes(params.rewriteQuery),
        userId: this.userId,
        userQuery: sanitizeCheckedNullBytes(params.userQuery),
        workspaceId: this.workspaceId ?? null,
      })
      .returning();

    return result[0];
  };

  update = async (
    id: string,
    params: Partial<UpdateMessageParams>,
    timing?: ModelTimingContext,
  ): Promise<{ success: boolean }> => {
    const { imageList, metadata, usage, ...message } = withoutNullBytes(params);
    // Accept legacy callers that still send `metadata.usage`, but persist usage
    // exclusively in the dedicated top-level column.
    const { usage: legacyUsage, ...metadataPatch } = withoutTurnFields(
      (metadata as Record<string, any>) || {},
    );
    const usageToWrite = usage ?? (legacyUsage as ModelUsage | undefined);
    const shouldUpdateMetadata = !!metadata || !!usageToWrite;
    // A patch that matches no row is a lost write, not a no-op: the caller asked
    // to persist content onto `id` and it went nowhere. Batched writers key their
    // retry ledger off this flag, so reporting success here silently drops data.
    let matchedRow = false;
    try {
      await runTimedStage(
        timing,
        'db.message.update.transaction',
        () =>
          this.db.transaction(async (trx) => {
            // 1. insert message files
            if (imageList && imageList.length > 0) {
              await runTimedStage(
                timing,
                'db.message.update.imageFiles.insert',
                () =>
                  trx.insert(messagesFiles).values(
                    imageList.map((file) => ({
                      fileId: file.id,
                      messageId: id,
                      userId: this.userId,
                      workspaceId: this.workspaceId ?? null,
                    })),
                  ),
                { imageCount: imageList.length },
              );
              await bindFileRef(trx, {
                fileIds: imageList.map((file) => file.id),
                ref: { id, type: 'message' },
                userId: this.userId,
              });
            }

            // 2. Merge non-usage metadata. A usage-bearing update also removes
            // any legacy `metadata.usage` left on the existing row.
            let mergedMetadata: Record<string, any> | undefined;
            if (shouldUpdateMetadata) {
              const [existingMessage] = await runTimedStage(
                timing,
                'db.message.update.metadata.select',
                () =>
                  trx
                    .select({ metadata: messages.metadata })
                    .from(messages)
                    .where(and(eq(messages.id, id), this.ownership())),
              );
              mergedMetadata = merge(existingMessage?.metadata || {}, metadataPatch);
              if (usageToWrite && mergedMetadata) delete mergedMetadata.usage;
            }
            const metadataToWrite = mergedMetadata;

            const [updated] = await runTimedStage(
              timing,
              'db.message.update.messages.update',
              () =>
                trx
                  .update(messages)
                  .set({
                    ...message,
                    ...(metadataToWrite && {
                      metadata: preserveTurnFields(sql`${messages.metadata}`, metadataToWrite),
                    }),
                    ...(usageToWrite && { usage: usageToWrite }),
                  })
                  .where(and(eq(messages.id, id), this.ownership()))
                  .returning({ topicId: messages.topicId }),
              { hasMetadata: !!metadataPatch, valueKeys: Object.keys(message) },
            );

            matchedRow = !!updated;

            if (
              updated?.topicId && // When this write carries token usage (assistant finalize / hetero
              // step), recompute the topic's denormalized usage rollup from its
              // messages. Gated on the *incoming* payload so streaming
              // content-only updates don't trigger needless recomputes.
              usageToWrite
            ) {
              await runTimedStage(
                timing,
                'db.message.update.topic.recomputeUsage',
                () => recomputeTopicUsage(trx, this.userId, updated.topicId!, this.workspaceId),
                { topicCount: 1 },
              );
            }
          }),
        {
          hasImageList: !!imageList?.length,
          hasMetadata: shouldUpdateMetadata,
          valueKeys: Object.keys(message),
        },
      );

      if (!matchedRow) {
        console.error(`Update message error: no message matched id ${id}`);
        return { success: false };
      }

      return { success: true };
    } catch (error) {
      console.error('Update message error:', error);
      return { success: false };
    }
  };

  /**
   * Flush a streamed assistant message's accumulated text, reasoning and
   * metadata, unless a newer snapshot is already stored: ONE conditional UPDATE.
   *
   * A request that timed out on one replica can still reach its flush after the
   * producer's retry (served by another replica) stored newer snapshots, and
   * writing then would roll the message back. The row's own
   * `metadata.heteroTextSnapshotSeq` / `heteroReasoningSnapshotSeq` (missing = 0)
   * say which write is newer, and checking them inside the statement avoids a
   * read round trip and the read-compare-write race of a separate lookup.
   *
   * Per channel: when `textSeq` (resp. `reasoningSeq`) is given and the stored
   * seq is greater, that channel's column and its seq stamp are left untouched;
   * an equal or lower stored seq is overwritten (a redelivery is idempotent).
   * Without a seq the channel is written unconditionally. When every channel
   * that carries a seq is stale and nothing else is written, no row changes.
   *
   * `metadata` is merged one level deep into the stored metadata (the seq keys
   * in it are ignored: pass them as `textSeq` / `reasoningSeq`). A `usage` in it
   * goes to the dedicated column like `update` does.
   *
   * @returns `applied: false` when the row is outside this scope or every
   * guarded channel was stale
   */
  updateStreamedContent = async (
    id: string,
    {
      content,
      metadata,
      reasoning,
      reasoningSeq,
      textSeq,
    }: {
      content?: string;
      metadata?: Record<string, any>;
      reasoning?: { content?: string };
      reasoningSeq?: number;
      textSeq?: number;
    },
  ): Promise<{ applied: boolean }> => {
    const { usage: rawUsage, ...rawMetadataPatch } = withoutTurnFields(metadata ?? {});
    const usage = sanitizeCheckedNullBytes(rawUsage);
    const metadataPatch = sanitizeCheckedNullBytes(rawMetadataPatch);
    const sanitizedContent = content !== undefined ? sanitizeCheckedNullBytes(content) : undefined;
    const sanitizedReasoning =
      reasoning !== undefined ? sanitizeCheckedNullBytes(reasoning) : undefined;

    const storedSeq = (key: string): SQL =>
      sql`(CASE WHEN jsonb_typeof(${messages.metadata} -> ${key}) = 'number' THEN (${messages.metadata} ->> ${key})::numeric ELSE 0 END)`;
    const staleWhen = (key: string, seq: number | undefined): SQL | undefined =>
      seq !== undefined && seq > 0 ? sql`${storedSeq(key)} > ${seq}` : undefined;
    const textStale = staleWhen('heteroTextSnapshotSeq', textSeq);
    const reasoningStale = staleWhen('heteroReasoningSnapshotSeq', reasoningSeq);

    /** The new value, or the stored one when this channel is stale. */
    const guarded = (stale: SQL | undefined, column: SQL, value: SQL): SQL =>
      stale ? sql`CASE WHEN ${stale} THEN ${column} ELSE ${value} END` : value;

    const seqStamp = (key: string, seq: number | undefined, stale: SQL | undefined): SQL =>
      seq === undefined
        ? sql`'{}'::jsonb`
        : stale
          ? sql`CASE WHEN ${stale} THEN '{}'::jsonb ELSE jsonb_build_object(${key}::text, ${seq}::numeric) END`
          : sql`jsonb_build_object(${key}::text, ${seq}::numeric)`;

    const set: Record<string, SQL | number | object> = {
      metadata: sql`${usage ? sql`(COALESCE(${messages.metadata}, '{}'::jsonb) - 'usage')` : sql`COALESCE(${messages.metadata}, '{}'::jsonb)`} || ${JSON.stringify(metadataPatch)}::jsonb || ${seqStamp('heteroTextSnapshotSeq', textSeq, textStale)} || ${seqStamp('heteroReasoningSnapshotSeq', reasoningSeq, reasoningStale)}`,
    };
    if (sanitizedContent !== undefined) {
      set.content = guarded(textStale, sql`${messages.content}`, sql`${sanitizedContent}`);
    }
    if (sanitizedReasoning !== undefined) {
      set.reasoning = guarded(
        reasoningStale,
        sql`${messages.reasoning}`,
        sql`${JSON.stringify(sanitizedReasoning)}::jsonb`,
      );
    }
    if (usage) set.usage = usage;

    // Every guarded channel that was passed is stale: the batch holds nothing
    // newer than the row, so metadata, usage and the topic roll-up stay as they are.
    const guardedStale = [textStale, reasoningStale].filter((s): s is SQL => !!s);
    const nothingNewer =
      guardedStale.length > 0 ? sql`NOT (${sql.join(guardedStale, sql` AND `)})` : undefined;

    const run = (db: Pick<LobeChatDatabase, 'update'>) =>
      db
        .update(messages)
        .set(set)
        .where(and(eq(messages.id, id), this.ownership(), nothingNewer))
        .returning({ topicId: messages.topicId });

    if (!usage) return { applied: (await run(this.db)).length > 0 };

    return this.db.transaction(async (trx) => {
      const [updated] = await run(trx);
      if (updated?.topicId) {
        await recomputeTopicUsage(trx, this.userId, updated.topicId, this.workspaceId);
      }
      return { applied: !!updated };
    });
  };

  updateMetadata = async (id: string, metadata: Record<string, any>) => {
    const item = await this.db.query.messages.findFirst({
      where: and(eq(messages.id, id), this.ownership()),
    });

    if (!item) return;

    const { usage: rawUsage, ...rawMetadataPatch } = withoutTurnFields(metadata);
    const usageToWrite = sanitizeCheckedNullBytes(rawUsage);
    const mergedMetadata = merge(item.metadata || {}, sanitizeCheckedNullBytes(rawMetadataPatch));
    if (usageToWrite) delete mergedMetadata.usage;

    return this.db
      .update(messages)
      .set({
        metadata: preserveTurnFields(sql`${messages.metadata}`, mergedMetadata),
        ...(usageToWrite && { usage: usageToWrite }),
      })
      .where(and(eq(messages.id, id), this.ownership()));
  };
}
