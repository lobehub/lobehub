import { parse } from '@lobechat/conversation-flow';
import type {
  ChatAudioItem,
  ChatFileItem,
  ChatVideoItem,
  ModelUsage,
  ThreadStatus,
  UIChatMessage,
} from '@lobechat/types';
import { MessageGroupType } from '@lobechat/types';
import { logTimingSink as logTiming, runTimedSinkStage as runTimedStage } from '@lobechat/utils';
import type { SQL } from 'drizzle-orm';
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import pMap from 'p-map';

import {
  documents,
  files,
  type MessageGroupItem,
  messageGroups,
  messagePlugins,
  messageQueries,
  messages,
  messagesFiles,
  messageTranslates,
  messageTTS,
  threads,
  users,
} from '../../schemas';
import { notFileBackedPlaceholder } from '../../utils/fileBackedPlaceholder';
import { notShareVisitorTopicRef } from '../../utils/shareVisitor';
import { buildWorkspaceWhere } from '../../utils/workspace';
import type { FileDocumentsMap } from './attachments';
import {
  createChatImageItem,
  FILE_URL_POST_PROCESS_CONCURRENCY,
  fileDocumentColumns,
  fileDocumentsOrder,
  groupMessageFilesByKind,
  materializeChatAudioItem,
  toFileDocumentsMap,
} from './attachments';
import { createdAtIso, messageStrictlyBefore } from './cursorWindow';
import {
  buildMessageGroupNode,
  compressedStateMarkerColumns,
  compressedToolSelectionColumn,
  filterGroupsByMemberScope,
  loadCompressedSelectionUserIds,
  loadCompressedStateRows,
  MAX_COMPRESSED_GROUP_MEMBERS,
  planMessageGroupHydration,
  selectCompressedGroupMembers,
} from './groupNodes';
import type { MessageRelationQueries } from './relations';
import type { MessageScopeArgs } from './scope';
import { MessageScope } from './scope';
import type {
  CompressedGroupMembersPage,
  MessageGroupNodeWindow,
  ModelTimingContext,
} from './types';
import { viewModelPluginState } from './viewModelPluginState';
import { viewModelReasoning } from './viewModelReasoning';
import {
  markOmittedToolContent,
  noOmittedToolContent,
  omittedToolContentLength,
  viewModelToolContent,
} from './viewModelToolContent';

export class MessageByIdsQueries extends MessageScope {
  private readonly relations: MessageRelationQueries;

  constructor(args: MessageScopeArgs, deps: { relations: MessageRelationQueries }) {
    super(...args);
    this.relations = deps.relations;
  }

  /**
   * Query messages by their IDs with full relations
   *
   * This is useful for getting full message data when you already have the IDs.
   * It reuses the same transformation logic as queryWithWhere.
   *
   * @param messageIds - Array of message IDs to query
   * @param options - Query options (postProcessUrl for file URL transformation)
   * @returns Messages with all related data (files, plugins, translations, etc.)
   */
  queryByIds = async (
    messageIds: string[],
    options: {
      /**
       * Opt IN to agent-share visitor rows. Reserved for internal callers
       * (`queryMessageGroupNodes`) that already resolved and authorized the
       * parent topic via {@link resolveTopicVisitorScope}; every row shares
       * that topic's visitor/creator identity, so the per-row NOT EXISTS
       * predicate baked into `this.ownership()` is redundant once the topic
       * itself has been classified. External callers must leave this false.
       */
      allowShareVisitor?: boolean;
      /** See `QueryMessageParams.omitOversizedToolContent`. */
      omitOversizedToolContent?: boolean;
      /** See `QueryMessageParams.omitReasoningContent`. */
      omitReasoningContent?: boolean;
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
      /** See `QueryMessageParams.viewModelPluginState`. */
      viewModelPluginState?: boolean;
    } = {},
  ): Promise<UIChatMessage[]> => {
    if (messageIds.length === 0) return [];

    const { postProcessUrl } = options;
    const scope =
      options.allowShareVisitor || this.includeShareVisitor
        ? this.workspaceScope()
        : this.ownership();

    // 1. Query messages with joins
    const result = await this.db
      .select({
        id: messages.id,
        role: messages.role,
        content: options.omitOversizedToolContent ? viewModelToolContent : messages.content,
        omittedToolContentLength: options.omitOversizedToolContent
          ? omittedToolContentLength
          : noOmittedToolContent,
        editorData: messages.editorData,
        reasoning: options.omitReasoningContent ? viewModelReasoning : messages.reasoning,
        search: messages.search,
        metadata: messages.metadata,
        usage: messages.usage,
        error: messages.error,

        model: messages.model,
        provider: messages.provider,

        createdAt: messages.createdAt,
        updatedAt: messages.updatedAt,

        sessionId: messages.sessionId,
        topicId: messages.topicId,
        parentId: messages.parentId,
        threadId: messages.threadId,

        // Group chat fields
        groupId: messages.groupId,
        agentId: messages.agentId,
        targetId: messages.targetId,

        sender: {
          // `id` MUST be the first selected field — see queryWithWhere's sender
          // selection for why (drizzle left-join nested-object nullification).
          id: users.id,
          avatar: users.avatar,
          fullName: users.fullName,
          username: users.username,
        },

        tools: messages.tools,
        tool_call_id: messagePlugins.toolCallId,

        plugin: {
          apiName: messagePlugins.apiName,
          arguments: messagePlugins.arguments,
          identifier: messagePlugins.identifier,
          type: messagePlugins.type,
        },
        pluginError: messagePlugins.error,
        pluginIntervention: messagePlugins.intervention,
        pluginState: options.viewModelPluginState ? viewModelPluginState : messagePlugins.state,

        translate: {
          content: messageTranslates.content,
          from: messageTranslates.from,
          to: messageTranslates.to,
        },

        ttsId: messageTTS.id,
        ttsContentMd5: messageTTS.contentMd5,
        ttsFile: messageTTS.fileId,
        ttsVoice: messageTTS.voice,
      })
      .from(messages)
      .where(and(scope, inArray(messages.id, messageIds)))
      .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .leftJoin(messageTranslates, eq(messageTranslates.id, messages.id))
      .leftJoin(messageTTS, eq(messageTTS.id, messages.id))
      .leftJoin(users, eq(users.id, messages.userId))
      .orderBy(asc(messages.createdAt), asc(messages.id));

    if (result.length === 0) return [];

    // 2. Run parallel queries for better performance
    const taskMessageIds = result.filter((m) => m.role === 'task').map((m) => m.id as string);

    const [rawRelatedFileList, chunksList, messageQueriesList, threadData] = await Promise.all([
      // 2a. Get related files
      this.db
        .select({
          fileType: files.fileType,
          id: messagesFiles.fileId,
          messageId: messagesFiles.messageId,
          metadata: files.metadata,
          name: files.name,
          size: files.size,
          url: files.url,
        })
        .from(messagesFiles)
        // Same anti-leak guard as queryMessageFileRelations: tombstone files
        // the viewer lost access to instead of leaking name/size/url.
        .leftJoin(
          files,
          and(
            eq(files.id, messagesFiles.fileId),
            buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files),
          ),
        )
        .where(inArray(messagesFiles.messageId, messageIds)),

      // 2b. Get related file chunks (visibility-guarded like queryWithWhere)
      this.relations.queryMessageChunkRelations(messageIds),

      // 2c. Get related message queries (RAG)
      this.db
        .select({
          id: messageQueries.id,
          messageId: messageQueries.messageId,
          rewriteQuery: messageQueries.rewriteQuery,
          userQuery: messageQueries.userQuery,
        })
        .from(messageQueries)
        .where(inArray(messageQueries.messageId, messageIds)),

      // 2d. Get thread info for task messages
      taskMessageIds.length > 0
        ? this.db
            .select({
              metadata: threads.metadata,
              sourceMessageId: threads.sourceMessageId,
              status: threads.status,
              threadId: threads.id,
              title: threads.title,
            })
            .from(threads)
            .where(
              and(
                buildWorkspaceWhere(
                  { userId: this.userId, workspaceId: this.workspaceId },
                  threads,
                ),
                inArray(threads.sourceMessageId, taskMessageIds),
              ),
            )
        : Promise.resolve([]),
    ]);

    // 3. Process file results
    const relatedFileList = await pMap(
      rawRelatedFileList,
      async (file) => {
        // Tombstoned by the visibility guard above — nothing to presign.
        if (file.name === null) return { ...file, url: '' };
        return {
          ...file,
          url: postProcessUrl
            ? await postProcessUrl(
                file.url,
                file as unknown as { fileType: string; id?: string | null },
              )
            : (file.url as string),
        };
      },
      { concurrency: FILE_URL_POST_PROCESS_CONCURRENCY },
    );

    // Get associated document content. Exclude tombstoned files — their parsed
    // document content must not leak through the unguarded documents join.
    const fileIds = relatedFileList
      .filter((file) => file.name !== null)
      .map((file) => file.id)
      .filter(Boolean);

    let documentsMap: FileDocumentsMap = {};

    if (fileIds.length > 0) {
      const documentsList = await this.db
        .select(fileDocumentColumns)
        .from(documents)
        .where(and(inArray(documents.fileId, fileIds), notFileBackedPlaceholder()))
        .orderBy(...fileDocumentsOrder);

      documentsMap = toFileDocumentsMap(documentsList);
    }

    const { audioList, fileList, imageList, videoList } = groupMessageFilesByKind(relatedFileList);

    // 4. Build thread map
    const threadMap = new Map(
      threadData.map((t) => {
        const metadata = t.metadata as Record<string, unknown> | null;
        return [
          t.sourceMessageId!,
          {
            clientMode: metadata?.clientMode as boolean | undefined,
            duration: metadata?.duration as number | undefined,
            status: t.status as ThreadStatus,
            threadId: t.threadId,
            title: t.title ?? undefined,
            totalCost: metadata?.totalCost as number | undefined,
            totalMessages: metadata?.totalMessages as number | undefined,
            totalTokens: metadata?.totalTokens as number | undefined,
            totalToolCalls: metadata?.totalToolCalls as number | undefined,
          },
        ];
      }),
    );

    // 6. Transform messages to UIChatMessage format
    return result.map(
      ({
        model,
        provider,
        translate,
        ttsId,
        ttsFile,
        ttsContentMd5,
        ttsVoice,
        sender,
        ...item
      }) => {
        const messageQuery = messageQueriesList.find((relation) => relation.messageId === item.id);
        return {
          ...markOmittedToolContent(item),
          // Same presence contract as queryWithWhere: collapse a null-id sender
          // (deleted account) to `null` so clients can rely on `sender?.id`.
          sender: sender?.id ? sender : null,
          chunksList: chunksList
            .filter((relation) => relation.messageId === item.id)
            .map((c) => ({
              ...c,
              similarity: c.similarity === null ? undefined : Number(c.similarity),
            })),

          extra: {
            model,
            provider,
            translate,
            tts: ttsId
              ? {
                  contentMd5: ttsContentMd5,
                  file: ttsFile,
                  voice: ttsVoice,
                }
              : undefined,
          },
          fileList: fileList
            .filter((relation) => relation.messageId === item.id)
            .map<ChatFileItem>(({ id, url, size, fileType, name }) =>
              // Nulled by the visibility guard: the viewer lost access to the
              // referenced file. Emit a tombstone (id only) so the UI renders
              // a no-access placeholder.
              name === null
                ? { fileType: '', id, inaccessible: true, name: '', size: 0, url: '' }
                : {
                    content: documentsMap[id]?.content,
                    originalCharCount: documentsMap[id]?.originalCharCount,
                    fileType: fileType!,
                    id,
                    name,
                    size: size!,
                    url,
                  },
            ),
          imageList: imageList
            .filter((relation) => relation.messageId === item.id)
            .map(({ fileType, id, metadata, name, url }) =>
              createChatImageItem({ fileType, id, metadata, name: name!, url }),
            ),

          model,

          provider,
          ragQuery: messageQuery?.rewriteQuery,
          ragQueryId: messageQuery?.id,
          ragRawQuery: messageQuery?.userQuery,
          // Add taskDetail for task messages
          taskDetail: item.role === 'task' ? threadMap.get(item.id as string) : undefined,
          // Prefer the dedicated `usage` column, falling back to legacy
          // `metadata.usage` for rows written before the migration.
          usage: item.usage ?? (item.metadata as { usage?: ModelUsage } | null)?.usage,
          videoList: videoList
            .filter((relation) => relation.messageId === item.id)
            .map<ChatVideoItem>(({ id, url, name }) => ({ alt: name!, id, url })),
          audioList: audioList
            .filter((relation) => relation.messageId === item.id)
            .map<ChatAudioItem>(materializeChatAudioItem),
        } as unknown as UIChatMessage;
      },
    );
  };

  /**
   * Query MessageGroup nodes for a topic
   * - compressedGroup: includes pinnedMessages and compressedMessages arrays
   * - compareGroup: includes children array
   *
   * @param topicId - The topic ID to query groups for
   * @param timeRange - Optional time range to filter groups (for pagination support)
   */
  queryMessageGroupNodes = async (
    topicId: string,
    timeRange?: { endTime: Date; startTime: Date },
    postProcessUrl?: (
      path: string | null,
      file: { fileType: string; id?: string | null },
    ) => Promise<string>,
    timing?: ModelTimingContext,
    options: {
      allowShareVisitor?: boolean;
      /** See `QueryMessagesOptions.groupMemberScope`. */
      memberScope?: SQL;
      /** See `QueryMessageParams.omitOversizedToolContent`. */
      omitOversizedToolContent?: boolean;
      /** See `QueryMessageParams.omitReasoningContent`. */
      omitReasoningContent?: boolean;
      /** See `QueryMessageParams.skipCompressedMembers`. */
      skipCompressedMembers?: boolean;
      /**
       * See `QueryMessageParams.viewModelPluginState`. Applies to the hydrated
       * members only: the runtime state of omitted members is read whole.
       */
      viewModelPluginState?: boolean;
      window?: MessageGroupNodeWindow;
    } = {},
  ): Promise<UIChatMessage[]> => {
    // Effective visitor gate — see `queryMessageGroupNodesForPage`. Absent
    // this predicate, a creator's default `query({ topicId })` on a visitor
    // topic returns no messages but still returns the group's synthetic
    // `compressedGroup` node (with its `content` summary) or `compareGroup`
    // node, leaking the visitor conversation shape.
    const includeVisitor = options.allowShareVisitor || this.includeShareVisitor;

    // 1. Query MessageGroups for this topic, optionally filtered by time range
    const whereConditions = [
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, messageGroups),
      eq(messageGroups.topicId, topicId),
      ...(includeVisitor ? [] : [notShareVisitorTopicRef(messageGroups.topicId)]),
    ];

    // Add time range filter if provided (for pagination)
    if (timeRange) {
      whereConditions.push(
        gte(messageGroups.createdAt, timeRange.startTime),
        lte(messageGroups.createdAt, timeRange.endTime),
      );
    }

    // Explicit half-open `[from, before)` window from cursor pagination, compared
    // against lossless microsecond strings so page boundaries stay exact.
    if (options.window?.from) {
      whereConditions.push(sql`${messageGroups.createdAt} >= ${options.window.from}::timestamptz`);
    }
    if (options.window?.before) {
      whereConditions.push(sql`${messageGroups.createdAt} < ${options.window.before}::timestamptz`);
    }

    const groups: MessageGroupItem[] = await runTimedStage(
      timing,
      'db.message.messageGroups.groups.select',
      () =>
        this.db
          .select()
          .from(messageGroups)
          .where(and(...whereConditions))
          .orderBy(asc(messageGroups.createdAt)),
      { hasTimeRange: !!timeRange, topicId },
    );
    logTiming(timing, 'db.message.messageGroups.groups.select:rows', { rowCount: groups.length });

    if (groups.length === 0) return [];

    const groupIds = groups.map((g) => g.id);
    // The caller has already classified visitor topics when this read opts in.
    const memberOwnership = includeVisitor ? this.workspaceScope() : this.ownership();
    if (!memberOwnership) return [];

    // 2. Get all message IDs that belong to these groups (using messageGroupId relation)
    const groupMessageRecords = await runTimedStage(
      timing,
      'db.message.messageGroups.messages.select',
      () =>
        this.db
          .select({
            favorite: messages.favorite,
            id: messages.id,
            messageGroupId: messages.messageGroupId,
            ...compressedStateMarkerColumns,
            ...(options.memberScope && {
              inScope: sql<boolean>`coalesce((${options.memberScope}), false)`,
            }),
            parentId: messages.parentId,
            role: messages.role,
            threadId: messages.threadId,
            // Operation preparation reads selections. Runtime step reads only need tool state.
            ...(!options.skipCompressedMembers && { toolSelection: compressedToolSelectionColumn }),
          })
          .from(messages)
          .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
          .where(and(memberOwnership, inArray(messages.messageGroupId, groupIds)))
          // `id` breaks `createdAt` ties so `compressedOmittedIds` and
          // `queryCompressedGroupMembers` page through the same order.
          .orderBy(asc(messages.createdAt), asc(messages.id)),
      { groupCount: groupIds.length },
    );
    logTiming(timing, 'db.message.messageGroups.messages.select:rows', {
      rowCount: groupMessageRecords.length,
    });

    // MessageGroups are stored per topic, but the main conversation and each
    // thread are separate conversations inside it: keep only the groups whose
    // members belong to this page.
    const scopedGroups = options.memberScope
      ? filterGroupsByMemberScope(groups, groupMessageRecords)
      : groups;
    if (scopedGroups.length === 0) return [];

    // A compression group only hydrates its newest members (see
    // `MAX_COMPRESSED_GROUP_MEMBERS`) plus the pinned ones, or none at all
    // with `skipCompressedMembers`.
    const plan = planMessageGroupHydration(
      scopedGroups,
      groupMessageRecords,
      options.skipCompressedMembers,
    );

    // 3. Query full message data using queryByIds (reuses all transformation logic),
    // and only the plugin state of omitted members that carry runtime state
    const [fullMessages, stateRows, activeSelectionUserIds] = await Promise.all([
      runTimedStage(
        timing,
        'db.message.messageGroups.queryByIds',
        () =>
          this.queryByIds(plan.idsToHydrate, {
            allowShareVisitor: includeVisitor,
            omitOversizedToolContent: options.omitOversizedToolContent,
            omitReasoningContent: options.omitReasoningContent,
            postProcessUrl,
            viewModelPluginState: options.viewModelPluginState,
          }),
        { messageCount: plan.idsToHydrate.length, totalMemberCount: groupMessageRecords.length },
      ),
      loadCompressedStateRows(this.db, plan.stateIds),
      loadCompressedSelectionUserIds(this.db, plan.selectionBranchGroupIds, memberOwnership),
    ]);

    // 4. Build MessageGroup nodes
    const messageMap = new Map(fullMessages.map((m) => [m.id, m]));
    return scopedGroups.map((group) =>
      buildMessageGroupNode(
        group,
        plan,
        messageMap,
        stateRows,
        activeSelectionUserIds.get(group.id),
      ),
    );
  };

  /**
   * Page backwards through a compression group's members that its node left
   * out (`compressedOmittedIds`), so a reader scrolling up the transcript can
   * keep going past the newest `MAX_COMPRESSED_GROUP_MEMBERS`.
   *
   * The page ends at `untilId` (inclusive, normally the newest omitted id the
   * client holds) and uses the same newest-slice + round-start trim as the node
   * itself, so consecutive pages parse as whole turns. A group outside the
   * caller's scope or topic, or an `untilId` that is not one of its members,
   * yields an empty page rather than an error: the client simply stops paging.
   * Pass the returned `nextUntilId` to read the page before this one.
   */
  queryCompressedGroupMembers = async (
    params: { groupId: string; topicId: string; untilId: string },
    options: {
      postProcessUrl?: (
        path: string | null,
        file: { fileType: string; id?: string | null },
      ) => Promise<string>;
    } = {},
  ): Promise<CompressedGroupMembersPage> => {
    const empty: CompressedGroupMembersPage = { messages: [] };
    const [group] = await this.db
      .select({ id: messageGroups.id })
      .from(messageGroups)
      .where(
        and(
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            messageGroups,
          ),
          eq(messageGroups.id, params.groupId),
          eq(messageGroups.topicId, params.topicId),
          eq(messageGroups.type, MessageGroupType.Compression),
          this.includeShareVisitor ? undefined : notShareVisitorTopicRef(messageGroups.topicId),
        ),
      )
      .limit(1);
    if (!group) return empty;

    const [until] = await this.db
      .select({ createdAt: createdAtIso })
      .from(messages)
      .where(
        and(
          this.ownership(),
          eq(messages.messageGroupId, group.id),
          eq(messages.id, params.untilId),
        ),
      )
      .limit(1);
    if (!until) return empty;

    // Read only the newest members up to `untilId` (keyset on `(createdAt, id)`,
    // the same order the node uses), one more than a page so the next
    // `untilId` is known, instead of every member of a large group per page.
    const newestFirst = await this.db
      .select({ id: messages.id, role: messages.role })
      .from(messages)
      .where(
        and(
          this.ownership(),
          eq(messages.messageGroupId, group.id),
          or(
            eq(messages.id, params.untilId),
            messageStrictlyBefore({ createdAt: until.createdAt, id: params.untilId }),
          ),
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(MAX_COMPRESSED_GROUP_MEMBERS + 1);

    const candidates = newestFirst.reverse();
    const page = selectCompressedGroupMembers(candidates);
    const fullMessages = await this.queryByIds(
      page.map((record) => record.id),
      { postProcessUrl: options.postProcessUrl },
    );
    const messageMap = new Map(fullMessages.map((m) => [m.id, m]));
    const ordered = page
      .map((record) => messageMap.get(record.id))
      .filter(Boolean) as UIChatMessage[];

    return {
      messages: parse(ordered).flatList,
      nextUntilId: candidates.at(-page.length - 1)?.id,
    };
  };
}
