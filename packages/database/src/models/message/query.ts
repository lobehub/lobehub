import type {
  ChatMessageError,
  ChatToolPayload,
  MessageMetadata,
  QueryMessageParams,
  UIChatMessage,
  WorkAccessScope,
} from '@lobechat/types';
import {
  getDurationMs,
  logTimingSink as logTiming,
  runTimedSinkStage as runTimedStage,
} from '@lobechat/utils';
import type { SQL } from 'drizzle-orm';
import { and, asc, count, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';

import { files, messagePlugins, messages, messagesFiles, users } from '../../schemas';
import { notAgentShareFile } from '../../utils/fileVisibility';
import { extractMessageSenderMetadata } from '../../utils/messageSenderMetadata';
import { notAutomatedPromptMessageRef } from '../../utils/searchableMessage';
import { notShareVisitorMessage } from '../../utils/shareVisitor';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { nonNull } from '../utils/rows';
import {
  createdAtIso,
  messageStrictlyAfter,
  messageStrictlyBefore,
  resolveCursorPageWindow,
} from './cursorWindow';
import type { MessageLookupQueries } from './lookup';
import type { MessagePageQueries } from './queryWithWhere';
import type { MessageRowCache } from './rowCache';
import type { MessageScopeArgs } from './scope';
import { MessageScope } from './scope';
import type {
  ModelTimingContext,
  QueryMessagesOptions,
  QueryTopicByCursorParams,
  TopicMessagesByCursorResult,
  TopicPreviewResult,
  TopicTranscriptMessage,
  TopicTranscriptResult,
} from './types';
import { toVisitorMessage } from './visitor';

const DEFAULT_TOPIC_PREVIEW_LIMIT = 15;
const MAX_TOPIC_PREVIEW_LIMIT = 30;
const TOPIC_PREVIEW_CONTENT_MAX_CHARS = 1500;

const truncatePreviewContent = (content: string | null, highlightQuery?: string): string => {
  const text = content ?? '';
  if (text.length <= TOPIC_PREVIEW_CONTENT_MAX_CHARS) return text;

  const trimmedQuery = highlightQuery?.trim();
  if (trimmedQuery) {
    const lowerText = text.toLowerCase();
    const lowerQuery = trimmedQuery.toLowerCase();
    let matchIndex = lowerText.indexOf(lowerQuery);
    let matchLength = lowerQuery.length;

    if (matchIndex === -1) {
      const tokens = trimmedQuery.split(/\s+/).filter(Boolean);
      for (const token of tokens) {
        const idx = lowerText.indexOf(token.toLowerCase());
        if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
          matchIndex = idx;
          matchLength = token.length;
        }
      }
    }

    if (matchIndex !== -1 && matchIndex + matchLength > TOPIC_PREVIEW_CONTENT_MAX_CHARS - 80) {
      const lead = Math.floor(TOPIC_PREVIEW_CONTENT_MAX_CHARS / 3);
      const start = Math.max(
        0,
        Math.min(matchIndex - lead, text.length - TOPIC_PREVIEW_CONTENT_MAX_CHARS),
      );
      const end = Math.min(text.length, start + TOPIC_PREVIEW_CONTENT_MAX_CHARS);
      return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
    }
  }

  return `${text.slice(0, TOPIC_PREVIEW_CONTENT_MAX_CHARS)}…`;
};

/** Default rounds per cursor page. */
const DEFAULT_ROUND_LIMIT = 10;
/** Default safety cap on rows scanned per cursor page. */
const DEFAULT_ROUND_COUNT_BUDGET = 2000;
/**
 * Row ceiling for the cursor path's underlying `queryWithWhere` fetch. The `where`
 * already bounds rows to the resolved round window; this only prevents an
 * unbounded scan and keeps `queryWithWhere`'s newest-first trim disabled (the
 * result stays below `pageSize`, so the trim guard never fires).
 */
const CURSOR_PAGE_CEILING = 100_000;

export class MessageConversationQueries extends MessageScope {
  private readonly lookups: MessageLookupQueries;
  private readonly page: MessagePageQueries;

  constructor(
    args: MessageScopeArgs,
    deps: { lookups: MessageLookupQueries; page: MessagePageQueries },
  ) {
    super(...args);
    this.lookups = deps.lookups;
    this.page = deps.page;
  }

  /**
   * The newest user message of each given topic, keyed by topic id. Used to
   * pre-inject recent same-channel history for IM platforms that can't read
   * chat history at runtime (e.g. WeChat). Only `role = 'user'` rows with
   * non-empty text are considered.
   */
  queryLastUserMessageByTopics = async (topicIds: string[]): Promise<Map<string, string>> => {
    if (topicIds.length === 0) return new Map();

    const rows = await this.db
      .selectDistinctOn([messages.topicId], {
        content: messages.content,
        topicId: messages.topicId,
      })
      .from(messages)
      .where(
        and(
          this.ownership(),
          inArray(messages.topicId, topicIds),
          eq(messages.role, 'user'),
          isNotNull(messages.content),
          ne(messages.content, ''),
        ),
      )
      // The id decides between equal timestamps, so every plan picks the same message.
      .orderBy(messages.topicId, desc(messages.createdAt), desc(messages.id));

    const result = new Map<string, string>();
    for (const row of rows) {
      // The WHERE clause filters both `content` and `topicId` to non-NULL.
      const content = nonNull(row.content, 'messages.content').trim();
      if (content) result.set(nonNull(row.topicId, 'messages.topic_id'), content);
    }
    return result;
  };

  /**
   * Query messages by params (high-level API)
   *
   * This is the main query method that handles common query patterns.
   * For custom queries, use `queryWithWhere` directly.
   */
  query = async (
    {
      agentId,
      before,
      current = 0,
      includeArtboardWorks,
      includeFileWorks,
      omitOversizedToolContent,
      omitReasoningContent,
      pageSize = 1000,
      sessionId,
      expandPendingCompressionGroups,
      skipCompressedMembers,
      stableHeadChunkSize,
      skipWorks,
      topicId,
      groupId,
      threadId,
      viewModelPluginState,
    }: QueryMessageParams = {},
    options: {
      /**
       * Opt IN to agent-share visitor messages. Visitor conversations persist
       * under the CREATOR's `userId` (only `topics.senderId` marks them), so
       * `this.ownership()` alone lets a creator read a visitor's full transcript
       * by passing its `topicId` — bypassing `allowCreatorViewSessions=false`.
       * Defaults to false so every creator-facing caller fails closed; only the
       * share-scoped read path ({@link MessageModel.queryForVisitor}) sets it.
       */
      allowShareVisitor?: boolean;
      attachmentOwner?: QueryMessagesOptions['attachmentOwner'];
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
      /** See {@link QueryMessagesOptions.rowCache}. */
      rowCache?: MessageRowCache;
      timing?: ModelTimingContext;
      /** See {@link QueryMessagesOptions.workAccessScope}. */
      workAccessScope?: WorkAccessScope;
    } = {},
  ) => {
    const queryStartedAt = Date.now();
    // Effective visitor gate: per-call `allowShareVisitor` OR the instance's
    // `includeShareVisitor`. Combined so `queryForVisitor(...)` still works
    // on a default-scoped instance (its explicit param overrides), AND a
    // share-runtime instance stops needing the param at every call site.
    const includeVisitor = options.allowShareVisitor || this.includeShareVisitor;
    const attachmentOwner = topicId && includeVisitor ? options.attachmentOwner : undefined;
    const timing = options.timing;

    // Topic-scope shortcut: when the caller pins a `topicId` and hasn't opted
    // in to visitor rows, resolve the topic's `senderId` ONCE and either fail
    // closed (visitor topic) or drop the per-row NOT EXISTS predicate that
    // `queryWithWhere` / `queryMessageGroupNodes` would otherwise re-check for
    // every message in the topic. Every row inside a topic shares its parent
    // topic's visitor/creator identity, so a single indexed topic lookup is
    // strictly stronger than the correlated subquery repeated per row.
    let topicScopeVerified = false;
    if (topicId && !includeVisitor) {
      const scope = await this.resolveTopicVisitorScope(topicId);
      if (scope === 'visitor') {
        logTiming(timing, 'db.message.query:done', {
          messageCount: 0,
          stageMs: getDurationMs(queryStartedAt),
        });
        return [];
      }
      topicScopeVerified = true;
    }
    // `queryWithWhere` already ANDs `notShareVisitorMessage()` via
    // `ownership()`, so the previous per-branch `shareVisitorCondition` in
    // the `where` was pure duplication — dropped. When `topicScopeVerified`
    // is true the predicate is redundant altogether (the topic has been
    // classified once), and we pass that verdict downstream via
    // `allowShareVisitor: effectiveIncludeVisitor` so `queryWithWhere` swaps
    // its scope from `ownership()` to `workspaceScope()` and skips the
    // per-row NOT EXISTS.
    const effectiveIncludeVisitor = includeVisitor || topicScopeVerified;
    logTiming(timing, 'db.message.query:start', {
      current,
      hasAgentId: !!agentId,
      hasGroupId: !!groupId,
      hasSessionId: !!sessionId,
      hasThreadId: !!threadId,
      hasTopicId: !!topicId,
      pageSize,
    });

    // Build agent condition (handles legacy sessionId lookup). A concrete topic
    // replaces it in every branch below, so only topic-less reads need the lookup.
    let agentCondition: SQL | undefined;
    if (topicId) {
      agentCondition = undefined;
    } else if (agentId) {
      agentCondition = await runTimedStage(
        timing,
        'db.message.query.buildAgentCondition',
        () => this.lookups.buildAgentCondition(agentId),
        { hasAgentId: true },
      );
    } else if (sessionId) {
      agentCondition = this.matchSession(sessionId);
    }

    // For thread queries, we need to fetch complete thread data (parent + thread messages)
    if (threadId) {
      const threadCondition = await runTimedStage(
        timing,
        'db.message.query.buildThreadCondition',
        () => this.lookups.buildThreadQueryCondition(threadId),
        { hasThreadId: true },
      );
      // A topic thread may contain replies from delegated agents. When the topic is known,
      // scope the complete thread to it instead of filtering those replies by the parent agent.
      const threadScopeCondition = topicId ? this.matchTopic(topicId) : agentCondition;
      const messageItems = await this.page.queryWithWhere({
        allowShareVisitor: effectiveIncludeVisitor,
        attachmentOwner,
        before,
        current,
        expandPendingCompressionGroups,
        groupMemberScope: threadCondition,
        includeArtboardWorks,
        includeFileWorks,
        omitOversizedToolContent,
        omitReasoningContent,
        pageSize,
        postProcessUrl: options.postProcessUrl,
        rowCache: options.rowCache,
        skipCompressedMembers,
        stableHeadChunkSize,
        skipWorks,
        timing,
        topicId: topicId ?? undefined,
        viewModelPluginState,
        workAccessScope: options.workAccessScope,
        where: and(threadScopeCondition, threadCondition),
      });
      logTiming(timing, 'db.message.query:done', {
        messageCount: messageItems.length,
        stageMs: getDurationMs(queryStartedAt),
      });
      return messageItems;
    }

    // For Group Chat queries: filter by groupId only (not agentId)
    // In Group Chat, all messages (user, supervisor, workers) should have groupId
    // and may have different agentIds, so we only filter by groupId + topicId
    if (groupId) {
      const whereCondition = and(
        eq(messages.groupId, groupId),
        this.matchTopic(topicId),
        this.matchThread(threadId),
      );

      const messageItems = await this.page.queryWithWhere({
        allowShareVisitor: effectiveIncludeVisitor,
        attachmentOwner,
        before,
        current,
        expandPendingCompressionGroups,
        // Main-conversation page: leave out the groups of the topic's threads.
        groupMemberScope: this.matchThread(threadId),
        includeArtboardWorks,
        includeFileWorks,
        omitOversizedToolContent,
        omitReasoningContent,
        pageSize,
        postProcessUrl: options.postProcessUrl,
        rowCache: options.rowCache,
        skipCompressedMembers,
        stableHeadChunkSize,
        skipWorks,
        timing,
        topicId: topicId ?? undefined,
        viewModelPluginState,
        workAccessScope: options.workAccessScope,
        where: whereCondition,
      });
      logTiming(timing, 'db.message.query:done', {
        messageCount: messageItems.length,
        stageMs: getDurationMs(queryStartedAt),
      });
      return messageItems;
    }

    // A concrete topic is the conversation boundary and may legitimately
    // contain messages from multiple agents (for example callAgent replies).
    // Inbox queries have no topic, so they still require agent/session scope.
    const conversationCondition = topicId
      ? this.matchTopic(topicId)
      : and(agentCondition ?? this.matchSession(sessionId), this.matchTopic(topicId));

    // Standard query with conversation/topic/group filters
    const whereCondition = and(
      conversationCondition,
      this.matchGroup(groupId),
      this.matchThread(threadId),
    );

    const messageItems = await this.page.queryWithWhere({
      allowShareVisitor: effectiveIncludeVisitor,
      attachmentOwner,
      before,
      current,
      expandPendingCompressionGroups,
      // Main-conversation page: leave out the groups of the topic's threads.
      groupMemberScope: this.matchThread(threadId),
      includeArtboardWorks,
      includeFileWorks,
      omitOversizedToolContent,
      omitReasoningContent,
      pageSize,
      postProcessUrl: options.postProcessUrl,
      rowCache: options.rowCache,
      skipCompressedMembers,
      stableHeadChunkSize,
      skipWorks,
      timing,
      topicId: topicId ?? undefined,
      viewModelPluginState,
      where: whereCondition,
      workAccessScope: options.workAccessScope,
    });
    logTiming(timing, 'db.message.query:done', {
      messageCount: messageItems.length,
      stageMs: getDurationMs(queryStartedAt),
    });
    return messageItems;
  };

  /**
   * Visitor-facing twin of {@link query} for agent-share reads.
   *
   * Share messages persist under the CREATOR's account, so `query()`'s joined
   * `sender` and the billing/model-snapshot fields describe the creator, not
   * the visitor reading them. Errors are projected to a classified type; model,
   * provider and spend never reach a visitor.
   */
  queryForVisitor = async (
    params: QueryMessageParams = {},
    options: {
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
      timing?: ModelTimingContext;
      /**
       * The visitor's share scope for Work summaries. Omitting it skips Work
       * assembly entirely (fail closed): the ordinary scope would join the
       * CREATOR's Works, which must never reach a visitor surface.
       */
      workAccessScope?: WorkAccessScope;
    } = {},
  ): Promise<UIChatMessage[]> => {
    // The only caller allowed past `query()`'s visitor guard: the topic was
    // already resolved and authorized as this visitor's own share topic.
    const messageItems = await this.query(
      { ...params, skipWorks: params.skipWorks || !options.workAccessScope },
      { ...options, allowShareVisitor: true },
    );
    return messageItems.map((message) => toVisitorMessage(message));
  };

  /**
   * Return a lightweight, ownership-scoped transcript for a topic.
   *
   * Unlike the conversation query, this intentionally does not infer missing
   * session, group, or thread filters as `IS NULL`, and it does not replace raw
   * message-group members with synthetic nodes. Consumers such as the CLI need
   * the complete persisted transcript and exact database pagination.
   */
  queryTopicTranscript = async ({
    includeFiles,
    limit,
    offset,
    topicId,
  }: {
    includeFiles?: boolean;
    limit: number;
    offset: number;
    topicId: string;
  }): Promise<TopicTranscriptResult> => {
    // Creator-facing only (CLI / topic transcript router): agent-share visitor
    // messages live under the creator's `userId`, so ownership alone would hand
    // the creator a visitor's full transcript from a raw topic id.
    const where = and(this.ownership(), eq(messages.topicId, topicId), notShareVisitorMessage());

    const [items, totalResult] = await Promise.all([
      this.db
        .select({
          agentId: messages.agentId,
          error: messages.error,
          metadata: messages.metadata,
          model: messages.model,
          pluginError: messagePlugins.error,
          provider: messages.provider,
          reasoning: messages.reasoning,
          toolCallId: messagePlugins.toolCallId,
          usage: messages.usage,
          content: messages.content,
          createdAt: messages.createdAt,
          id: messages.id,
          messageGroupId: messages.messageGroupId,
          parentId: messages.parentId,
          role: messages.role,
          threadId: messages.threadId,
          tools: messages.tools,
        })
        .from(messages)
        .leftJoin(messagePlugins, and(eq(messagePlugins.id, messages.id), this.pluginsOwnership()))
        .where(where)
        .orderBy(asc(messages.createdAt), asc(messages.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: count(messages.id) })
        .from(messages)
        .where(where),
    ]);

    const byMessage = new Map<string, NonNullable<TopicTranscriptMessage['files']>>();
    if (includeFiles && items.length) {
      // A workspace-visible message can outlive the viewer's access to its
      // file. Omit even the reference if the source is no longer visible.
      const visible = await this.db
        .select({
          fileType: files.fileType,
          id: files.id,
          messageId: messagesFiles.messageId,
          name: files.name,
          size: files.size,
        })
        .from(messagesFiles)
        .innerJoin(files, eq(files.id, messagesFiles.fileId))
        .where(
          and(
            inArray(
              messagesFiles.messageId,
              items.map(({ id }) => id),
            ),
            buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files),
            // Visitor uploads can share the creator's user id but never this creator-facing grant.
            notAgentShareFile(files.metadata),
          ),
        )
        .orderBy(asc(files.id));
      for (const { messageId, ...file } of visible) {
        const refs = byMessage.get(messageId) ?? [];
        refs.push(file);
        byMessage.set(messageId, refs);
      }
    }

    return {
      items: items.map(({ tools, usage, ...message }) => ({
        ...message,
        ...(includeFiles && { files: byMessage.get(message.id) ?? [] }),
        error: message.error as ChatMessageError | null,
        metadata: message.metadata as MessageMetadata | null,
        tools: Array.isArray(tools) ? (tools as ChatToolPayload[]) : null,
        usage: usage ?? message.metadata?.usage ?? null,
      })),
      total: totalResult[0]?.count ?? 0,
    };
  };

  /**
   * Return a minimal read-only window of non-empty user/assistant messages for
   * previewing a topic in search results. Centers around `aroundMessageId`
   * when supplied and found; otherwise returns the latest messages.
   */
  queryTopicPreviewMessages = async ({
    aroundMessageId,
    highlightQuery,
    limit = DEFAULT_TOPIC_PREVIEW_LIMIT,
    topicId,
  }: {
    aroundMessageId?: string;
    highlightQuery?: string;
    limit?: number;
    topicId: string;
  }): Promise<TopicPreviewResult> => {
    const resolvedLimit = Math.min(MAX_TOPIC_PREVIEW_LIMIT, Math.max(1, limit));
    const where = and(
      this.ownership(),
      eq(messages.topicId, topicId),
      notShareVisitorMessage(),
      notAutomatedPromptMessageRef(),
      inArray(messages.role, ['user', 'assistant']),
      sql`coalesce(btrim(${messages.content}), '') <> ''`,
    );
    const selectFields = {
      agentId: messages.agentId,
      content: messages.content,
      createdAt: messages.createdAt,
      id: messages.id,
      metadata: messages.metadata,
      role: messages.role,
      sender: {
        // `id` MUST be the first selected field so Drizzle does not collapse
        // avatar-less senders to `null` on a left join.
        id: users.id,
        avatar: users.avatar,
        fullName: users.fullName,
        username: users.username,
      },
    };
    const toPreviewMessage = (row: {
      agentId: string | null;
      content: string | null;
      createdAt: Date;
      id: string;
      metadata: unknown;
      role: string;
      sender: {
        avatar: string | null;
        fullName: string | null;
        id: string;
        username: string | null;
      } | null;
    }) => ({
      agentId: row.agentId,
      content: truncatePreviewContent(
        row.content,
        aroundMessageId && row.id === aroundMessageId ? highlightQuery : undefined,
      ),
      createdAt: row.createdAt,
      id: row.id,
      metadata: row.role === 'user' ? extractMessageSenderMetadata(row.metadata) : null,
      role: row.role,
      sender: row.role === 'user' && row.sender?.id ? row.sender : null,
    });

    const totalPromise = this.db
      .select({ count: count(messages.id) })
      .from(messages)
      .where(where);

    if (aroundMessageId) {
      const [[target], totalResult] = await Promise.all([
        this.db
          .select({ ...selectFields, createdAtIso })
          .from(messages)
          .leftJoin(users, eq(messages.userId, users.id))
          .where(and(where, eq(messages.id, aroundMessageId)))
          .limit(1),
        totalPromise,
      ]);
      const total = totalResult[0]?.count ?? 0;

      if (target) {
        const beforeLimit = Math.floor((resolvedLimit - 1) / 3);
        const cursor = { createdAt: target.createdAtIso, id: target.id };
        const beforeRows = await this.db
          .select(selectFields)
          .from(messages)
          .leftJoin(users, eq(messages.userId, users.id))
          .where(and(where, messageStrictlyBefore(cursor)))
          .orderBy(desc(messages.createdAt), desc(messages.id))
          .limit(beforeLimit + 1);
        const hasEarlier = beforeRows.length > beforeLimit;
        const beforeItems = beforeRows.slice(0, beforeLimit).reverse();
        const afterLimit = Math.max(0, resolvedLimit - 1 - beforeItems.length);
        const afterRows = await this.db
          .select(selectFields)
          .from(messages)
          .leftJoin(users, eq(messages.userId, users.id))
          .where(and(where, messageStrictlyAfter(cursor)))
          .orderBy(asc(messages.createdAt), asc(messages.id))
          .limit(afterLimit + 1);
        const hasLater = afterRows.length > afterLimit;
        const afterItems = afterRows.slice(0, afterLimit);

        return {
          hasEarlier,
          hasLater,
          items: [...beforeItems, target, ...afterItems].map(toPreviewMessage),
          matchedMessageId: target.id,
          total,
        };
      }

      const latestRows = await this.db
        .select(selectFields)
        .from(messages)
        .leftJoin(users, eq(messages.userId, users.id))
        .where(where)
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(resolvedLimit);
      const items = latestRows.reverse().map(toPreviewMessage);
      return {
        hasEarlier: total > items.length,
        hasLater: false,
        items,
        matchedMessageId: null,
        total,
      };
    }

    const [latestRows, totalResult] = await Promise.all([
      this.db
        .select(selectFields)
        .from(messages)
        .leftJoin(users, eq(messages.userId, users.id))
        .where(where)
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(resolvedLimit),
      totalPromise,
    ]);
    const total = totalResult[0]?.count ?? 0;
    const items = latestRows.reverse().map(toPreviewMessage);

    return {
      hasEarlier: total > items.length,
      hasLater: false,
      items,
      matchedMessageId: null,
      total,
    };
  };

  /**
   * Lightweight parent/group links for the FULL message tree of a topic,
   * INCLUDING messages hidden inside MessageGroups (compression / parallel).
   *
   * `query` replaces grouped messages with synthetic group nodes that expose
   * neither their members' `parentId` nor (for compaction) the group's
   * `parentMessageId`, so branch-ancestry can't be reconstructed from `query`
   * output alone. This returns the raw `id → parentId` / `messageGroupId` links
   * so callers (e.g. server-runtime regenerate pruning) can walk ancestry across
   * a compacted range.
   */
  queryTopicMessageTree = async ({
    threadId,
    topicId,
  }: {
    threadId?: string | null;
    topicId: string;
  }): Promise<{ id: string; messageGroupId: string | null; parentId: string | null }[]> => {
    return this.db
      .select({
        id: messages.id,
        messageGroupId: messages.messageGroupId,
        parentId: messages.parentId,
      })
      .from(messages)
      .where(and(this.ownership(), this.matchTopic(topicId), this.matchThread(threadId)));
  };

  /**
   * Cursor-paginated read of a topic's mainline conversation, aligned to round
   * boundaries (a mainline `user` message starts a round). Built for callers that
   * only DISPLAY history and never resend it to the model — server-runtime
   * (gateway) and local hetero agents — where eagerly loading the whole transcript
   * is wasteful on long topics. Legacy client mode keeps using `query` (full
   * fetch) because it resends the entire session each turn.
   *
   * Initial load (`cursor` omitted) returns the newest `roundLimit` rounds, or
   * fewer if `countBudget` is reached first, but the current round is always
   * whole. Pass the returned `nextCursor` to load the previous rounds (scroll up).
   * Unlike offset paging, cursors land on round boundaries, so consecutive pages
   * are gap-free and never split a round.
   */
  queryTopicMessagesByCursor = async (
    {
      countBudget = DEFAULT_ROUND_COUNT_BUDGET,
      cursor,
      direction = 'backward',
      groupId,
      includeArtboardWorks,
      includeFileWorks,
      omitOversizedToolContent,
      omitReasoningContent,
      roundLimit = DEFAULT_ROUND_LIMIT,
      skipWorks,
      topicId,
      viewModelPluginState,
    }: QueryTopicByCursorParams,
    options: {
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
      timing?: ModelTimingContext;
    } = {},
  ): Promise<TopicMessagesByCursorResult> => {
    // Same visitor gate as `query`: a creator's read of an agent-share visitor
    // topic fails closed, and a verified creator topic skips the per-row check.
    if (!this.includeShareVisitor && (await this.resolveTopicVisitorScope(topicId)) === 'visitor') {
      return { hasMore: false, messages: [], nextCursor: null };
    }

    // Mainline = this topic (and its chat group, if any), not in a thread. Like
    // the standard `query`, a concrete topic is the conversation boundary: it is
    // NOT narrowed by agent/session, because a topic may legitimately hold rows
    // from several agents (e.g. `callAgent` / delegated replies).
    const mainlineWhere = and(
      this.matchTopic(topicId),
      this.matchGroup(groupId),
      this.matchThread(undefined),
    );

    const { groupNodeWindow, hasMore, nextCursor, where } = await resolveCursorPageWindow(this.db, {
      countBudget,
      cursor,
      direction,
      mainlineWhere,
      roundLimit,
      scopeWhere: this.ownership(),
    });

    const messages = await this.page.queryWithWhere({
      allowShareVisitor: true,
      current: 0,
      // The windowed `where` would drop groups whose members predate the page.
      groupMemberScope: this.matchThread(undefined),
      includeArtboardWorks,
      includeFileWorks,
      omitOversizedToolContent,
      omitReasoningContent,
      pageSize: CURSOR_PAGE_CEILING,
      postProcessUrl: options.postProcessUrl,
      skipWorks,
      timing: options.timing,
      topicId,
      viewModelPluginState,
      where,
      // Only assemble group nodes within this page's window (not the whole topic),
      // so scroll-up pages don't repeat groups or eagerly load compressed history.
      groupNodeWindow,
    });

    return { hasMore, messages, nextCursor };
  };
}
