import { LOADING_FLAT } from '@lobechat/const';
import {
  collectCompressionResources,
  collectDocumentReads,
  contextReplayFileIds,
  countContextTokens,
  mayHoldLibraryText,
  type RevokedDocumentReads,
  withholdRevokedDocumentReads,
  withoutRecordedOutputUsage,
} from '@lobechat/context-engine';
import { type CompressionGroupResult, type LobeChatDatabase } from '@lobechat/database';
import { CompressionRepository } from '@lobechat/database';
import { normalizeHeterogeneousMessageError } from '@lobechat/heterogeneous-agents/errors';
import { normalizeChatMessageError } from '@lobechat/model-runtime/errors';
import {
  type CompressionGroupMetadata,
  type CreateMessageParams,
  type HeterogeneousToolStateSnapshot,
  type QueryMessageParams,
  type UIChatMessage,
  type UpdateMessageParams,
  type WorkAccessScope,
} from '@lobechat/types';
import { createTimingHelpers, getDurationMs } from '@lobechat/utils';
import pMap from 'p-map';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import type { MessageRowCache } from '@/database/models/message';
import { MessageModel } from '@/database/models/message';
import type { WorkTypeOptIn } from '@/database/models/work/registry';
import { unwrapPgError } from '@/server/modules/AgentRuntime/pgError';

import { loadContextReplays, logContextLoss, revokedContextSources } from '../contextReplay';
import { FileService } from '../file';
import { TrashService } from '../trash';
import { resolveMessageFileUrls } from './resolveMessageFileUrls';

/** Apply the same error contract to single and batched message writes. */
const normalizeMessageError = <T extends Pick<UpdateMessageParams, 'error'>>(value: T): T =>
  value.error
    ? {
        ...value,
        error: normalizeHeterogeneousMessageError(normalizeChatMessageError(value.error)),
      }
    : value;

/** What a finished compression did, for a topic of the Go engine. The sizes are what the next request holds of these messages. */
interface CompressionOutcome {
  applied: true;
  messageCount: number;
  messageGroupId: string;
  tokensAfter: number;
  tokensBefore: number;
}

const summaryAsMessage = (content: string | null) => ({ content, role: 'user' }) as UIChatMessage;

const countTokens = (messages: UIChatMessage[]) =>
  countContextTokens({ messages: messages.map(withoutRecordedOutputUsage) }).adjustedTotal;

interface QueryOptions {
  agentId?: string | null;
  groupId?: string | null;
  sessionId?: string | null;
  threadId?: string | null;
  timingRequestId?: string;
  timingStartedAt?: number;
  topicId?: string | null;
}

const { createPrefixedTimingContext, logTiming, toTimingContext } = createTimingHelpers(
  'lobe-server:chat:lobehub:timing',
);

const logMessageTiming = (
  options: QueryOptions | undefined,
  event: string,
  metadata?: Record<string, unknown>,
) => {
  logTiming(toTimingContext(options), event, metadata);
};

const createModelTiming = (options: QueryOptions | undefined, prefix: string) =>
  createPrefixedTimingContext(toTimingContext(options), prefix);

/**
 * Reduce a failed write to something the caller can act on. Drizzle wraps driver
 * errors in a generic `Failed query: insert into ...` whose message is the whole
 * statement plus its params — too noisy to return, and it may carry message
 * content. The driver error underneath (`cause`) holds the actionable part: the
 * SQLSTATE and the violated constraint.
 */
const describeBatchMutateError = (error: unknown): string => {
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  const driverError = (cause ?? error) as
    { code?: string; constraint?: string; message?: string } | undefined;

  const detail = [driverError?.constraint, driverError?.code, driverError?.message]
    .filter(Boolean)
    .join(' | ');

  return (detail || String(error)).slice(0, 300);
};

interface CreateMessageResult {
  id: string;
  messages: any[];
}

export type MessageBatchOperation =
  | {
      message: CreateMessageParams;
      type: 'createMessage';
    }
  | {
      id: string;
      type: 'updateMessage';
      value: UpdateMessageParams;
    }
  | {
      id: string;
      type: 'updateToolMessage';
      value: {
        content?: string;
        heterogeneousToolState?: HeterogeneousToolStateSnapshot;
        metadata?: Record<string, any>;
        pluginError?: any;
        pluginState?: Record<string, any>;
      };
    };

/**
 * Message Service
 *
 * Encapsulates repeated "mutation + conditional query" logic.
 * After performing update/delete operations, conditionally returns message list based on sessionId/topicId.
 */
export class MessageService {
  private messageModel: MessageModel;
  private fileService: FileService;
  private compressionRepository: CompressionRepository;
  private trashService: TrashService;
  private workTypeOptIn: WorkTypeOptIn;
  private compressionAccess: Parameters<typeof loadContextReplays>[0];

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    options: { includeShareVisitor?: boolean; workTypeOptIn?: WorkTypeOptIn } = {},
  ) {
    this.compressionAccess = { db, userId, workspaceId };
    this.workTypeOptIn = options.workTypeOptIn ?? {};
    this.messageModel = new MessageModel(db, userId, workspaceId, undefined, {
      includeShareVisitor: options.includeShareVisitor,
    });
    this.fileService = new FileService(db, userId, workspaceId);
    this.compressionRepository = new CompressionRepository(db, userId, workspaceId);
    this.trashService = new TrashService(db, userId, workspaceId);
  }

  /**
   * Unified URL processing function
   */
  private get postProcessUrl() {
    return (path: string | null, file: { fileType: string; id?: string | null }) =>
      this.fileService.getFileAccessUrl({ id: file.id, url: path });
  }

  /**
   * Unified query options
   */
  private getQueryOptions() {
    return {
      groupAssistantMessages: false,
      postProcessUrl: this.postProcessUrl,
    };
  }

  private withWorkTypes<T extends object>(params: T): T & WorkTypeOptIn {
    return { ...params, ...this.workTypeOptIn };
  }

  /**
   * Query messages and return response with success status (used after mutations)
   * Prioritize agentId, fallback to sessionId if not provided (for backwards compatibility)
   */
  private async queryWithSuccess(
    options?: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    if (
      !options ||
      (options.agentId === undefined &&
        options.sessionId === undefined &&
        options.topicId === undefined)
    ) {
      logMessageTiming(options, 'lambda.message.update.queryMessages:skipped');
      return { success: true };
    }

    const { agentId, sessionId, topicId, groupId, threadId } = options;

    const queryStartedAt = Date.now();
    const modelTiming = createModelTiming(options, 'lambda.message.update.queryMessages');
    const messages = await this.messageModel.query(
      this.withWorkTypes({ agentId, groupId, sessionId, threadId, topicId }),
      {
        ...this.getQueryOptions(),
        ...(modelTiming ? { timing: modelTiming } : {}),
      },
    );
    logMessageTiming(options, 'lambda.message.update.queryMessages:done', {
      messageCount: messages.length,
      stageMs: getDurationMs(queryStartedAt),
    });

    return { messages, success: true };
  }

  /**
   * Fetch the canonical message list for an agent / topic scope, using the
   * standard UIChatMessage shape (file URLs resolved through FileService).
   *
   * Mirrors the read path exposed by the `message.getMessages` trpc lambda
   * so server-internal callers (e.g. agent runtime stream events) can push
   * the same payload the client would otherwise fetch.
   */
  async queryMessages(
    params: QueryMessageParams,
    options?: {
      /**
       * Include agent-share visitor rows. `MessageModel.query()` hides them by
       * default (they live under the creator's account but belong to the
       * visitor); only run-execution seams whose topic is already resolved and
       * authorized may opt in.
       */
      allowShareVisitor?: boolean;
      /** See `QueryMessagesOptions.rowCache`. */
      rowCache?: MessageRowCache;
      /** Agent Share boundary for the Work summaries (see `MessageModel.query`). */
      workAccessScope?: WorkAccessScope;
    },
  ): Promise<UIChatMessage[]> {
    return this.messageModel.query(params, {
      ...this.getQueryOptions(),
      ...(options?.allowShareVisitor && { allowShareVisitor: true }),
      ...(options?.rowCache && { rowCache: options.rowCache }),
      ...(options?.workAccessScope && { workAccessScope: options.workAccessScope }),
    });
  }

  /**
   * Build the UI view from an already authorized, unprocessed DB snapshot.
   *
   * Never projects: this is the PUSH path, and a pushed snapshot is only ever
   * sent to a client that did not declare protocol 2 — an older bundle that
   * cannot fetch an omitted payload back. Protocol-2 clients receive a
   * `message_patch` revision instead and read through `message.getMessages`,
   * which is where the projection decision is made.
   */
  async prepareUiMessages(messages: UIChatMessage[]) {
    return resolveMessageFileUrls(messages, (file) => this.fileService.getFileAccessUrl(file));
  }

  /**
   * The stored tool payload behind a projected message.
   *
   * The UI read path hands back a view model (see `@lobechat/tool-view-model`),
   * which is all the inline card renders. Surfaces that show the real thing —
   * the crawl detail portal, the raw/debug viewer — call this when the message
   * they hold is flagged `payloadOmitted`.
   *
   * Ownership is enforced by the two model reads, so a foreign message id
   * resolves to `undefined` rather than another user's tool output.
   */
  async getToolResultPayload(
    messageId: string,
  ): Promise<{ content: string; pluginState?: unknown } | undefined> {
    const [message, plugin] = await Promise.all([
      this.messageModel.findById(messageId),
      this.messageModel.findMessagePlugin(messageId),
    ]);

    if (!message) return undefined;

    return { content: message.content ?? '', pluginState: plugin?.state };
  }

  /**
   * Stored tool payloads for several messages at once.
   *
   * A topic can hold hundreds of projected tool rows, and an export needs every
   * one of them; asking per row would be that many authenticated round trips,
   * each repeating the same authorization and joins. Ownership is enforced by
   * the model read, so ids the caller may not see simply do not come back.
   */
  async getToolResultPayloads(
    messageIds: string[],
  ): Promise<Record<string, { content: string; pluginState?: unknown }>> {
    if (messageIds.length === 0) return {};

    const rows = await this.messageModel.queryByIds(messageIds);

    return Object.fromEntries(
      rows.map((row) => [row.id, { content: row.content ?? '', pluginState: row.pluginState }]),
    );
  }

  /**
   * Quiet write-behind batch for streaming runtimes. Unlike createMessage /
   * updateMessage, this intentionally does not query the full message list after
   * each write; callers flush before reconciliation boundaries themselves.
   */
  async batchMutate(operations: MessageBatchOperation[]): Promise<{
    results: {
      error?: string;
      id?: string;
      index: number;
      success: boolean;
      type: MessageBatchOperation['type'];
    }[];
    success: boolean;
  }> {
    const results: {
      error?: string;
      id?: string;
      index: number;
      success: boolean;
      type: MessageBatchOperation['type'];
    }[] = [];

    for (const [index, operation] of operations.entries()) {
      try {
        if (operation.type === 'createMessage') {
          const item = await this.messageModel.create(
            normalizeMessageError(operation.message),
            operation.message.id,
          );
          results.push({ id: item.id, index, success: true, type: operation.type });
          continue;
        }

        if (operation.type === 'updateToolMessage') {
          const result = await this.messageModel.updateToolMessage(operation.id, operation.value);
          results.push({ id: operation.id, index, success: result.success, type: operation.type });
          continue;
        }

        const result = await this.messageModel.update(
          operation.id,
          normalizeMessageError(operation.value),
        );
        results.push({ id: operation.id, index, success: result.success, type: operation.type });
      } catch (error) {
        console.error('[MessageService] batchMutate operation failed:', error);
        results.push({
          error: describeBatchMutateError(error),
          id: operation.type === 'createMessage' ? operation.message.id : operation.id,
          index,
          success: false,
          type: operation.type,
        });
      }
    }

    return { results, success: results.every((result) => result.success) };
  }

  /**
   * Create a new message and return the complete message list
   * Pattern: create + query
   *
   * This method combines message creation and querying into a single operation,
   * reducing the need for separate refresh calls and improving performance.
   */
  async createMessage(params: CreateMessageParams): Promise<CreateMessageResult> {
    // 1. Create the message (using agentId). Honor a caller-pre-allocated id
    //    when present (passing `undefined` falls back to the model's genId
    //    default), so flows that chain parentId across not-yet-created messages
    //    (e.g. the subagent run coordinator) can assign ids up front.
    const item = await this.messageModel
      .create(normalizeMessageError(params), params.id)
      .catch(async (error: unknown) => {
        const pg = unwrapPgError(error);
        if (
          params.role !== 'assistant' ||
          !params.clientId ||
          pg?.code !== '23505' ||
          pg.constraint !== 'message_client_id_user_unique'
        )
          throw error;
        const saved = await this.messageModel.findByClientId(params.clientId);
        if (
          !saved ||
          saved.role !== 'assistant' ||
          ['agentId', 'topicId', 'threadId', 'groupId', 'parentId'].some(
            (key) =>
              (saved[key as keyof typeof saved] ?? null) !==
              (params[key as keyof typeof params] ?? null),
          )
        )
          throw error;
        return saved;
      });

    // 2. Query all messages for this agent/topic
    // Use agentId field for query
    const messages = await this.messageModel.query(
      this.withWorkTypes({
        agentId: params.agentId,
        current: 0,
        groupId: params.groupId,
        pageSize: 9999,
        threadId: params.threadId,
        topicId: params.topicId,
      }),
      {
        postProcessUrl: this.postProcessUrl,
      },
    );

    // 3. Return the result
    return {
      id: item.id,
      messages,
    };
  }

  /**
   * Remove messages with optional message list return.
   * Recycle bin: the rows are stamped (children re-parented, usage recomputed)
   * and registered so they can be restored; the hard delete runs at purge.
   * `permanent` skips the bin for internal cleanup whose rows must never come
   * back (e.g. the partial rows a restart recovery replaces with the
   * authoritative transcript — restoring them would revive a stale branch).
   * Pattern: trash + conditional query
   */
  async removeMessages(ids: string[], options?: QueryOptions, removal?: { permanent?: boolean }) {
    if (removal?.permanent) await this.messageModel.deleteMessages(ids);
    else await this.trashService.trashMessages(ids);
    return this.queryWithSuccess(options);
  }

  /**
   * Remove single message with optional message list return
   * Pattern: trash + conditional query
   */
  async removeMessage(id: string, options?: QueryOptions) {
    await this.trashService.trashMessages([id]);
    return this.queryWithSuccess(options);
  }

  /**
   * Update message RAG with optional message list return
   * Pattern: update + conditional query
   */
  async updateMessageRAG(id: string, value: any, options?: QueryOptions) {
    await this.messageModel.updateMessageRAG(id, value);
    return this.queryWithSuccess(options);
  }

  /**
   * Update plugin error with optional message list return
   * Pattern: update + conditional query
   */
  async updatePluginError(id: string, value: any, options?: QueryOptions) {
    await this.messageModel.updateMessagePlugin(id, { error: value });
    return this.queryWithSuccess(options);
  }

  /**
   * Update plugin state and return message list
   * Pattern: update + conditional query
   */
  async updatePluginState(
    id: string,
    value: any,
    options: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    await this.messageModel.updatePluginState(id, value);
    return this.queryWithSuccess(options);
  }

  /**
   * Update message plugin and return message list
   * Pattern: update + conditional query
   */
  async updateMessagePlugin(
    id: string,
    value: any,
    options: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    await this.messageModel.updateMessagePlugin(id, value);
    return this.queryWithSuccess(options);
  }

  /**
   * Update message and return message list
   * Pattern: update + conditional query
   */
  async updateMessage(
    id: string,
    value: UpdateMessageParams,
    options: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    value = normalizeMessageError(value);

    const updateStartedAt = Date.now();
    const modelTiming = createModelTiming(options, 'lambda.message.update.dbUpdate');
    const result = modelTiming
      ? await this.messageModel.update(id, value as any, modelTiming)
      : await this.messageModel.update(id, value as any);
    logMessageTiming(options, 'lambda.message.update.dbUpdate:done', {
      stageMs: getDurationMs(updateStartedAt),
      valueKeys: Object.keys(value ?? {}),
    });

    if (result?.success === false) {
      return { success: false };
    }

    return this.queryWithSuccess(options);
  }

  /**
   * Update message metadata with optional message list return
   * Pattern: update + conditional query
   */
  async updateMetadata(id: string, value: any, options?: QueryOptions) {
    await this.messageModel.updateMetadata(id, value);
    return this.queryWithSuccess(options);
  }

  /**
   * Update tool message with content, metadata, pluginState, and pluginError in a single transaction
   * This prevents race conditions when updating multiple fields
   * Pattern: update + conditional query
   */
  async updateToolMessage(
    id: string,
    value: {
      content?: string;
      heterogeneousToolState?: HeterogeneousToolStateSnapshot;
      metadata?: Record<string, any>;
      pluginError?: any;
      pluginState?: Record<string, any>;
    },
    options?: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    const result = await this.messageModel.updateToolMessage(id, value);
    if (!result.success) {
      return { success: false };
    }
    return this.queryWithSuccess(options);
  }

  /**
   * Add files to a message
   * Pattern: update + conditional query
   */
  async addFilesToMessage(
    messageId: string,
    fileIds: string[],
    options?: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    const result = await this.messageModel.addFiles(messageId, fileIds);
    if (!result.success) {
      return { success: false };
    }
    return this.queryWithSuccess(options);
  }

  /**
   * Update tool arguments by toolCallId - updates both tool message plugin.arguments
   * and parent assistant message tools[].arguments atomically
   *
   * This method uses toolCallId (the stable identifier from AI response) instead of
   * tool message ID, which allows updating arguments even when the tool message
   * hasn't been persisted yet (e.g., during intervention pending state).
   *
   * @param toolCallId - The tool call ID (stable identifier from AI response)
   * @param args - The new arguments value (will be stringified if object)
   * @param options - Query options for returning updated messages
   */
  async updateToolArguments(
    toolCallId: string,
    args: string | Record<string, unknown>,
    options?: QueryOptions,
  ): Promise<{ messages?: UIChatMessage[]; success: boolean }> {
    const argsString = typeof args === 'string' ? args : JSON.stringify(args);

    const result = await this.messageModel.updateToolArguments(toolCallId, argsString);
    if (!result.success) {
      return { success: false };
    }
    return this.queryWithSuccess(options);
  }

  // =============== Compression Methods ===============

  private async inspectCompressionSources(
    selected: UIChatMessage[],
    sourceGroups: CompressionGroupResult[],
    options: QueryOptions & { allowShareVisitor?: boolean },
    alreadyWithheldSelectedReads?: ReadonlySet<string>,
  ): Promise<{ revokedSelectedReads: RevokedDocumentReads[]; withheldDocumentReads: string[] }> {
    const sourceMembersByGroup = await pMap(
      sourceGroups,
      async (group) => ({
        group,
        members: await this.compressionRepository.getCompressedMessages(group.id),
      }),
      { concurrency: 5 },
    );
    const allSourceMemberIds = sourceMembersByGroup.flatMap(({ members }) =>
      members.map((message) => message.id),
    );
    const sourceMessages =
      allSourceMemberIds.length > 0
        ? await this.messageModel.queryByIds(
            allSourceMemberIds,
            options.allowShareVisitor ? { allowShareVisitor: true } : undefined,
          )
        : [];
    const sourceMessageById = new Map(sourceMessages.map((message) => [message.id, message]));
    const history = [...selected, ...sourceMessages];
    const resolvedAgentId =
      options.agentId || history.find((message) => message.agentId)?.agentId || undefined;
    const access = {
      ...this.compressionAccess,
      agentId: resolvedAgentId,
      topicId: options.topicId ?? undefined,
    };
    const { deletedLibraries, invalidatedBy, snapshots } = await loadContextReplays(
      access,
      history.map((message) => message.id),
    );
    const revokedFiles = await revokedContextSources(
      access,
      contextReplayFileIds(history).map((id) => `file:${id}`),
    );
    const invalidatedSnapshots = Object.values(snapshots).filter(
      (snapshot) => snapshot.invalidated,
    ).length;
    // A summary may not carry on what a deleted library held.
    const keepsLibraryText =
      deletedLibraries.length > 0 &&
      (sourceGroups.length > 0 ||
        history.some((message) => mayHoldLibraryText(message, access.agentId)));
    if (invalidatedSnapshots || revokedFiles.length || keepsLibraryText) {
      logContextLoss({
        agentId: access.agentId,
        event: 'compression_blocked',
        invalidatedSnapshots,
        sources: [...invalidatedBy, ...revokedFiles, ...(keepsLibraryText ? deletedLibraries : [])],
        topicId: access.topicId,
        userId: access.userId,
        workspaceId: access.workspaceId,
      });
      throw new Error('Compression source access has been revoked');
    }

    // Prior compression groups already baked their member text into `group.content`
    // (`existingSummary`). A revoked read inside one is safe only when that group had
    // already withheld the read before its summary was generated.
    const uncheckedSourceReads = sourceMembersByGroup.flatMap(({ group, members }) => {
      const withheld = new Set(group.metadata?.withheldDocumentReads ?? []);
      const groupMessages = members
        .map((member) => sourceMessageById.get(member.id))
        .filter((message): message is UIChatMessage => Boolean(message));
      return collectDocumentReads(groupMessages).filter((read) => !withheld.has(read.documentId));
    });
    const revokedSourceGroupReads = await pMap(
      uncheckedSourceReads,
      (read) =>
        revokedContextSources({ ...access, agentId: read.agentId ?? access.agentId }, [
          `document-read:${read.documentId}`,
        ]),
      { concurrency: 5 },
    );
    if (revokedSourceGroupReads.some((ids) => ids.length > 0)) {
      throw new Error('Compression source access has been revoked');
    }

    // Check reads in `selected`: during `createCompressionGroup` we withhold any
    // revoked tool results before returning `messagesToSummarize` to the summarizer;
    // during `finalizeCompression` we verify no new read was revoked after summarizing started.
    const selectedReads = collectDocumentReads(selected);
    const selectedReadChecks = await pMap(
      selectedReads,
      async (read) => ({
        read,
        revoked: await revokedContextSources(
          { ...access, agentId: read.agentId ?? access.agentId },
          [`document-read:${read.documentId}`],
        ),
      }),
      { concurrency: 5 },
    );
    const failedSelectedReads = selectedReadChecks
      .filter(({ revoked }) => revoked.length > 0)
      .map(({ read }) => read);

    if (
      alreadyWithheldSelectedReads &&
      failedSelectedReads.some((read) => !alreadyWithheldSelectedReads.has(read.documentId))
    ) {
      throw new Error('Compression source access has been revoked');
    }

    const revokedIdsByMember = new Map<string | undefined, Set<string>>();
    for (const read of selectedReads) {
      const member = read.agentId && read.agentId !== access.agentId ? read.agentId : undefined;
      if (!revokedIdsByMember.has(member)) revokedIdsByMember.set(member, new Set());
    }
    for (const read of failedSelectedReads) {
      const member = read.agentId && read.agentId !== access.agentId ? read.agentId : undefined;
      const set = revokedIdsByMember.get(member) ?? new Set<string>();
      set.add(read.documentId);
      revokedIdsByMember.set(member, set);
    }

    const revokedSelectedReads: RevokedDocumentReads[] =
      failedSelectedReads.length === 0
        ? []
        : [...revokedIdsByMember.entries()].map(([member, ids]) => ({
            ...(member && { agentId: member }),
            documentIds: [...ids].sort(),
          }));

    const inheritedWithheld = sourceGroups.flatMap(
      (group) => group.metadata?.withheldDocumentReads ?? [],
    );
    // Only preserve a withholding marker when every occurrence entering the new
    // summary was actually withheld. A restored document read again (or still live
    // on another member / un-withheld source group) reaches `messagesToSummarize`
    // or `existingSummary` in full, so its marker must be cleared (across both
    // binding id and backing documentId aliases).
    const liveReads = [
      ...uncheckedSourceReads,
      ...selectedReadChecks.filter(({ revoked }) => revoked.length === 0).map(({ read }) => read),
    ];
    const liveReadIds = new Set(liveReads.map((read) => read.documentId));
    const candidateWithheld = [
      ...new Set([...inheritedWithheld, ...failedSelectedReads.map((read) => read.documentId)]),
    ];
    if (candidateWithheld.length > 0 && liveReadIds.size > 0) {
      const agentIds = [
        ...new Set(
          [access.agentId, ...liveReads.map((read) => read.agentId)].filter((id): id is string =>
            Boolean(id),
          ),
        ),
      ];
      if (agentIds.length > 0) {
        const agentDocumentModel = new AgentDocumentModel(
          access.db,
          access.userId,
          access.workspaceId,
        );
        const bindings = (
          await pMap(
            agentIds,
            (targetAgentId) =>
              agentDocumentModel.listBindingStatesByRefs(targetAgentId, [
                ...candidateWithheld,
                ...liveReadIds,
              ]),
            { concurrency: 5 },
          )
        ).flat();
        for (const binding of bindings) {
          if (liveReadIds.has(binding.id) || liveReadIds.has(binding.documentId)) {
            liveReadIds.add(binding.id);
            liveReadIds.add(binding.documentId);
          }
        }
      }
    }
    const withheldDocumentReads = candidateWithheld.filter((id) => !liveReadIds.has(id)).sort();

    return { revokedSelectedReads, withheldDocumentReads };
  }

  /**
   * Read what a compression of these messages needs, without changing anything:
   * the messages with revoked reads withheld, the older summaries it replaces and
   * the metadata its group will carry.
   */
  async prepareCompression(
    topicId: string,
    messageIds: string[],
    options?: QueryOptions & { allowShareVisitor?: boolean; sourceGroupIds?: string[] },
  ) {
    const selectedIds = [...new Set(messageIds)];
    const sourceGroupIds = [...new Set(options?.sourceGroupIds ?? [])];
    const selected = await this.messageModel.queryByIds(selectedIds, {
      ...this.getQueryOptions(),
      ...(options?.allowShareVisitor && { allowShareVisitor: true }),
    });
    if (
      selected.length !== selectedIds.length ||
      selected.some(
        (message) =>
          message.topicId !== topicId || (message.threadId ?? null) !== (options?.threadId ?? null),
      )
    )
      throw new Error('Compression selection belongs to another conversation or is unavailable');
    const selectedById = new Map(selected.map((message) => [message.id, message]));
    const rawMessagesToSummarize = selectedIds.map((id) => selectedById.get(id)!);
    const sourceGroups = (await this.compressionRepository.getCompressionGroups(topicId)).filter(
      (group) => sourceGroupIds.includes(group.id),
    );
    if (sourceGroups.length !== sourceGroupIds.length)
      throw new Error('Compression source group is unavailable');
    const { revokedSelectedReads, withheldDocumentReads } = await this.inspectCompressionSources(
      rawMessagesToSummarize,
      sourceGroups,
      {
        ...options,
        topicId,
      },
    );
    const { messages: messagesToSummarize } = withholdRevokedDocumentReads(
      rawMessagesToSummarize,
      revokedSelectedReads,
    );
    // The files, URLs and skills the summarized tool calls used, after older summaries'
    // own lists: the model is pointed at them to re-read, since their contents leave
    // the context with these messages. Built from the withheld copy, so a revoked
    // document never shows up.
    const resources = collectCompressionResources(
      messagesToSummarize,
      sourceGroups.map((group) => group.metadata?.resources),
    );

    return {
      existingSummary:
        sourceGroups
          .map((group) => group.content)
          .filter(Boolean)
          .join('\n\n') || undefined,
      messagesToSummarize,
      metadata: {
        originalMessageCount: selectedIds.length,
        ...(resources && { resources }),
        ...(withheldDocumentReads.length > 0 && { withheldDocumentReads }),
      } satisfies CompressionGroupMetadata,
      selectedIds,
      sourceGroupIds,
    };
  }

  /** Refuse a summary whose sources lost access while it was being written. */
  async recheckCompression(
    topicId: string,
    messageIds: string[],
    withheldDocumentReads: string[] = [],
    options?: QueryOptions & { allowShareVisitor?: boolean; sourceGroupIds?: string[] },
  ) {
    const sourceGroups = (await this.compressionRepository.getCompressionGroups(topicId)).filter(
      (group) => options?.sourceGroupIds?.includes(group.id),
    );
    await this.inspectCompressionSources(
      await this.messageModel.queryByIds(
        messageIds,
        options?.allowShareVisitor ? { allowShareVisitor: true } : undefined,
      ),
      sourceGroups,
      { ...options, topicId },
      new Set(withheldDocumentReads),
    );
  }

  /**
   * Create a compression group for messages
   * Creates a placeholder group, marks messages as compressed, and returns updated messages
   *
   * @param topicId - The topic ID
   * @param messageIds - IDs of messages to compress
   * @param options - Query options for returning updated messages
   */
  async createCompressionGroup(
    topicId: string,
    messageIds: string[],
    options?: QueryOptions & { requireIdleBranch?: boolean; sourceGroupIds?: string[] },
  ): Promise<{
    existingSummary?: string;
    messageGroupId: string;
    messages?: UIChatMessage[];
    messagesToSummarize: UIChatMessage[];
    success: boolean;
  }> {
    const { existingSummary, messagesToSummarize, metadata, selectedIds, sourceGroupIds } =
      await this.prepareCompression(topicId, messageIds, options);

    // 2. Create compression group with placeholder content
    const messageGroupId = await this.compressionRepository.createCompressionGroup({
      ...(options?.requireIdleBranch && { requireIdleBranch: true }),
      // Server-persisted pending groups keep this placeholder until finalize writes the summary.
      content: LOADING_FLAT,
      messageIds: selectedIds,
      metadata,
      sourceGroupIds,
      threadId: options?.threadId,
      topicId,
    });

    // 3. Query updated messages (compressed messages will be grouped)
    let messages: UIChatMessage[];
    try {
      messages = await this.messageModel.query(
        this.withWorkTypes({ topicId, ...options }),
        this.getQueryOptions(),
      );
    } catch (error) {
      await this.compressionRepository.deleteCompressionGroup(messageGroupId, {
        topicId,
        threadId: options?.threadId,
      });
      throw error;
    }

    return {
      existingSummary,
      messageGroupId,
      messages,
      messagesToSummarize,
      success: true,
    };
  }

  /**
   * Finalize compression by updating the group with actual summary content
   *
   * @param messageGroupId - The compression group ID
   * @param content - The generated summary content
   * @param params - Parameters for querying messages
   */
  async finalizeCompression(
    messageGroupId: string,
    content: string,
    params: {
      agentId: string;
      groupId?: string | null;
      sourceGroupIds?: string[];
      threadId?: string | null;
      topicId: string;
    },
  ): Promise<Partial<CompressionOutcome> & { messages?: UIChatMessage[]; success: boolean }> {
    const { agentId, groupId, sourceGroupIds, threadId, topicId } = params;

    const requestedSourceGroupIds = [...new Set(sourceGroupIds ?? [])];
    const [members, allGroups] = await Promise.all([
      this.compressionRepository.getCompressedMessages(messageGroupId),
      this.compressionRepository.getCompressionGroups(topicId),
    ]);
    const pendingGroup = allGroups.find((group) => group.id === messageGroupId);
    const sourceGroups = allGroups.filter((group) => requestedSourceGroupIds.includes(group.id));
    const summarized = await this.messageModel.queryByIds(members.map((message) => message.id));
    await this.inspectCompressionSources(
      summarized,
      sourceGroups,
      params,
      new Set(pendingGroup?.metadata?.withheldDocumentReads ?? []),
    );

    // 1. Update the new group and atomically replace prior compression groups.
    const onGo = await this.compressionRepository.finalizeCompressionGroup({
      content,
      groupId: messageGroupId,
      sourceGroupIds,
      threadId,
      topicId,
    });

    // 2. Query final messages
    const queryOptions = { agentId, groupId, threadId, topicId };
    const finalMessages = await this.messageModel.query(
      this.withWorkTypes(queryOptions),
      this.getQueryOptions(),
    );
    if (!onGo) return { messages: finalMessages, success: true };

    const covered = await this.compressionRepository.getCompressedMessages(messageGroupId);
    return {
      applied: true,
      messageCount: covered.length,
      messageGroupId,
      messages: finalMessages,
      tokensAfter: countTokens([summaryAsMessage(content)]),
      tokensBefore: countTokens([
        ...sourceGroups.map((group) => summaryAsMessage(group.content)),
        ...summarized,
      ]),
      success: true,
    };
  }

  /**
   * Update message group metadata (e.g., expanded state)
   */
  async updateMessageGroupMetadata(
    messageGroupId: string,
    metadata: { expanded?: boolean },
    context: QueryOptions,
  ): Promise<{ messages: UIChatMessage[] }> {
    await this.compressionRepository.updateMetadata(messageGroupId, metadata);

    const messages = await this.messageModel.query(
      this.withWorkTypes(context),
      this.getQueryOptions(),
    );

    return { messages };
  }

  /**
   * Cancel compression by deleting the compression group and restoring original messages
   *
   * @param messageGroupId - The compression group ID to cancel
   * @param context - Query options for returning updated messages
   */
  async cancelCompression(
    messageGroupId: string,
    context: QueryOptions,
  ): Promise<{ messages: UIChatMessage[]; success: boolean }> {
    // Delete compression group (this also unmarks messages)
    await this.compressionRepository.deleteCompressionGroup(messageGroupId, {
      threadId: context.threadId,
      topicId: context.topicId ?? undefined,
    });

    // Query updated messages
    const messages = await this.messageModel.query(
      this.withWorkTypes(context),
      this.getQueryOptions(),
    );

    return { messages, success: true };
  }
}
