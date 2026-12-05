import { getActiveUserMessageIds, parse } from '@lobechat/conversation-flow';
import type { ChatToolPayload, CompressedToolSelection, UIChatMessage } from '@lobechat/types';
import { MessageGroupType } from '@lobechat/types';
import { isNonEmptyString } from '@lobechat/utils/object';
import type { SQL } from 'drizzle-orm';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { MessageGroupItem } from '../../schemas';
import { messagePlugins, messages } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/**
 * Most members a `compressedGroup` node hydrates into `compressedMessages`.
 * A long-running topic compresses thousands of messages into one group, and
 * every read of the topic used to load each of them in full and run them
 * through `parse()` — one such read of a 5k-member group held a server
 * instance for ~2 minutes and stalled every request sharing it. The newest
 * members are kept (aligned to a round start); pinned members load regardless,
 * and omitted members keep only their runtime state: plugin state as flat
 * `tool` rows and persisted user tool selections on the group node.
 */
export const MAX_COMPRESSED_GROUP_MEMBERS = 300;

/**
 * Tool calls whose `pluginState` later runs read back from history to restore
 * activated skills and tools (see `extractActivatedSkillsFromMessages` /
 * `extractActivatedToolIdsFromMessages` in `@lobechat/agent-runtime`): the
 * activation APIs of these identifiers only — their command / script /
 * resource calls carry no restored state and can be large. Literal copies —
 * the tool packages are not database dependencies.
 */
const STATE_BEARING_TOOL_IDENTIFIERS = new Set(['lobe-activator', 'lobe-skills']);
const STATE_BEARING_API_NAMES = new Set(['activateSkill', 'activateTools']);

interface ToolSelectionProjection extends Omit<CompressedToolSelection, 'selectedToolIds'> {
  selectedToolIds: unknown[];
}

/**
 * Columns the light member select adds (it left-joins `message_plugins`), so
 * an omitted member that carries runtime state is known without loading it.
 */
export const compressedStateMarkerColumns = {
  // Key test, not `IS NOT NULL` on an extracted value — see jsonbNullTest.test.ts.
  carriesTodos: sql<boolean>`coalesce(jsonb_exists(${messagePlugins.state}, 'todos'), false)`,
  pluginApiName: messagePlugins.apiName,
  pluginIdentifier: messagePlugins.identifier,
  // Match turn discovery's exclusion of bot and externally injected turns.
  // Keep the effective agent ID that parse() would assign to a sub-agent row.
  toolSelection: sql<ToolSelectionProjection | null>`case
    when ${messages.role} = 'user'
      and jsonb_typeof(${messages.metadata} -> 'selectedToolIds') = 'array'
      and coalesce(${messages.metadata} -> 'botSender', 'null'::jsonb) in ('null', 'false', '0', '""')
      and coalesce(${messages.metadata} -> 'externalOrigin', 'null'::jsonb) in ('null', 'false', '0', '""')
    then jsonb_build_object(
      'agentId', case when ${messages.metadata} ->> 'scope' = 'sub_agent'
        then coalesce(nullif(${messages.metadata} ->> 'subAgentId', ''), ${messages.agentId})
        else ${messages.agentId}
      end,
      'selectedToolIds', ${messages.metadata} -> 'selectedToolIds'
    )
  end`,
};

/** The light per-member row read before any member is hydrated. */
export interface MessageGroupMemberRecord {
  carriesTodos: boolean | null;
  favorite: boolean | null;
  id: string;
  /**
   * The member belongs to the conversation being read (see
   * `QueryMessagesOptions.groupMemberScope`). Selected only for scoped reads.
   */
  inScope?: boolean | null;
  messageGroupId: string | null;
  parentId?: string | null;
  pluginApiName: string | null;
  pluginIdentifier: string | null;
  role: string | null;
  threadId?: string | null;
  toolSelection?: ToolSelectionProjection | null;
}

/**
 * Keep the groups that belong to the conversation being read: a group with a
 * member in scope, or one with no members at all (nothing places it elsewhere).
 */
export const filterGroupsByMemberScope = <T extends Pick<MessageGroupRow, 'id'>>(
  groups: T[],
  records: Pick<MessageGroupMemberRecord, 'inScope' | 'messageGroupId'>[],
): T[] => {
  const groupsWithMembers = new Set<string>();
  const groupsInScope = new Set<string>();
  for (const record of records) {
    if (!record.messageGroupId) continue;
    groupsWithMembers.add(record.messageGroupId);
    if (record.inScope) groupsInScope.add(record.messageGroupId);
  }

  return groups.filter((group) => !groupsWithMembers.has(group.id) || groupsInScope.has(group.id));
};

/**
 * The thread a group's members all belong to, or `null` for the main
 * conversation. Mixed or empty groups have none: `undefined`.
 */
const resolveGroupThreadId = (
  records: Pick<MessageGroupMemberRecord, 'threadId'>[],
): string | null | undefined => {
  if (records.length === 0 || records[0].threadId === undefined) return undefined;
  const threadId = records[0].threadId ?? null;
  return records.every((record) => (record.threadId ?? null) === threadId) ? threadId : undefined;
};

const carriesRuntimeState = (record: MessageGroupMemberRecord) =>
  record.role === 'tool' &&
  (record.carriesTodos === true ||
    (!!record.pluginIdentifier &&
      STATE_BEARING_TOOL_IDENTIFIERS.has(record.pluginIdentifier) &&
      !!record.pluginApiName &&
      STATE_BEARING_API_NAMES.has(record.pluginApiName)));

const hasBranchPoint = (members: MessageGroupMemberRecord[]): boolean => {
  const parents = new Set<string>();
  for (const { parentId, role } of members) {
    if (!parentId || role === 'tool') continue;
    if (parents.has(parentId)) return true;
    parents.add(parentId);
  }
  return false;
};

type MessageGroupRow = Pick<
  MessageGroupItem,
  'content' | 'createdAt' | 'id' | 'metadata' | 'topicId' | 'type' | 'updatedAt'
>;

/**
 * Pick the members of one compression group to hydrate: the newest
 * {@link MAX_COMPRESSED_GROUP_MEMBERS}, trimmed forward to the first mainline
 * `user` message so the slice parses as one chain (same rule as the newest-page
 * trim in `MessageModel.queryWithWhere`). A slice with no user message is kept whole.
 */
export const selectCompressedGroupMembers = <T extends { role: string | null }>(
  members: T[],
  limit: number = MAX_COMPRESSED_GROUP_MEMBERS,
): T[] => {
  if (members.length <= limit) return members;

  const tail = members.slice(-limit);
  const firstRoundStart = tail.findIndex((member) => member.role === 'user');
  return firstRoundStart > 0 ? tail.slice(firstRoundStart) : tail;
};

export interface MessageGroupHydrationPlan {
  /** Members to hydrate per group: all of a compare group, the capped slice of a compression group. */
  hydratedByGroup: Map<string, MessageGroupMemberRecord[]>;
  /** Every id `queryByIds` must load: the hydrated members plus pinned compression members. */
  idsToHydrate: string[];
  /** All members per group, ascending. */
  recordsByGroup: Map<string, MessageGroupMemberRecord[]>;
  /** Branched groups whose omitted tool selections need active-path filtering. */
  selectionBranchGroupIds: string[];
  /** Omitted compression members that carry runtime state, per group, ascending. */
  stateByGroup: Map<string, MessageGroupMemberRecord[]>;
  /** Every id whose plugin state `loadCompressedStateRows` must load. */
  stateIds: string[];
}

export const planMessageGroupHydration = (
  groups: Pick<MessageGroupRow, 'id' | 'type'>[],
  records: MessageGroupMemberRecord[],
  /**
   * Hydrate no compression member, pinned ones included: every member is
   * omitted, and those carrying runtime state keep only the projected state.
   * A group holding both a branch point and runtime state still hydrates as
   * without the option: `parse()` keeps only the active branch, while flat
   * state would also restore choices and activations from abandoned branches.
   */
  skipCompressedMembers = false,
): MessageGroupHydrationPlan => {
  const recordsByGroup = new Map<string, MessageGroupMemberRecord[]>();
  for (const record of records) {
    if (!record.messageGroupId) continue;
    const groupRecords = recordsByGroup.get(record.messageGroupId) ?? [];
    groupRecords.push(record);
    recordsByGroup.set(record.messageGroupId, groupRecords);
  }

  const hydratedByGroup = new Map<string, MessageGroupMemberRecord[]>();
  const stateByGroup = new Map<string, MessageGroupMemberRecord[]>();
  const ids = new Set<string>();
  const selectionBranchGroupIds: string[] = [];
  const stateIds: string[] = [];
  for (const group of groups) {
    const groupRecords = recordsByGroup.get(group.id) ?? [];
    const isCompression = group.type === MessageGroupType.Compression;
    const hasBranches =
      isCompression &&
      (skipCompressedMembers || groupRecords.length > MAX_COMPRESSED_GROUP_MEMBERS) &&
      hasBranchPoint(groupRecords);
    const skipMembers =
      skipCompressedMembers &&
      !(
        hasBranches &&
        groupRecords.some((record) => carriesRuntimeState(record) || record.toolSelection)
      );
    const hydrated = !isCompression
      ? groupRecords
      : skipMembers
        ? []
        : selectCompressedGroupMembers(groupRecords);
    hydratedByGroup.set(group.id, hydrated);
    for (const record of hydrated) ids.add(record.id);
    if (!isCompression) continue;

    if (!skipMembers) {
      for (const record of groupRecords) if (record.favorite) ids.add(record.id);
    }
    const omitted = groupRecords.slice(0, groupRecords.length - hydrated.length);
    if (hasBranches && omitted.some((record) => record.toolSelection)) {
      selectionBranchGroupIds.push(group.id);
    }
    const stateRecords = omitted.filter(carriesRuntimeState);
    stateByGroup.set(group.id, stateRecords);
    for (const record of stateRecords) stateIds.push(record.id);
  }

  return {
    hydratedByGroup,
    idsToHydrate: [...ids],
    recordsByGroup,
    selectionBranchGroupIds,
    stateByGroup,
    stateIds,
  };
};

export interface CompressedStateRow {
  apiName: string | null;
  createdAt: Date;
  id: string;
  identifier: string | null;
  state: unknown;
  type: string | null;
  updatedAt: Date;
}

/**
 * Plugin payload + state of the omitted state-bearing members — no message
 * content, which is what makes hydrating every member expensive. The ids come
 * from the caller's scoped member select.
 */
export const loadCompressedStateRows = async (
  db: LobeChatDatabase,
  ids: string[],
): Promise<Map<string, CompressedStateRow>> => {
  if (ids.length === 0) return new Map();

  const rows = await db
    .select({
      apiName: messagePlugins.apiName,
      createdAt: messages.createdAt,
      id: messagePlugins.id,
      identifier: messagePlugins.identifier,
      state: messagePlugins.state,
      type: messagePlugins.type,
      updatedAt: messages.updatedAt,
    })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(inArray(messagePlugins.id, ids));

  return new Map(rows.map((row) => [row.id, row]));
};

/** Run the conversation's branch rules over IDs and routing data only. */
export const loadCompressedSelectionUserIds = async (
  db: LobeChatDatabase,
  groupIds: string[],
  scope: SQL | undefined,
): Promise<Map<string, Set<string>>> => {
  if (groupIds.length === 0) return new Map();

  const rows = await db
    .select({
      agentId: messages.agentId,
      createdAt: messages.createdAt,
      groupId: messages.groupId,
      id: messages.id,
      messageGroupId: messages.messageGroupId,
      metadata: sql<UIChatMessage['metadata']>`jsonb_strip_nulls(jsonb_build_object(
        'activeBranchIndex', ${messages.metadata} -> 'activeBranchIndex',
        'activeColumn', ${messages.metadata} -> 'activeColumn',
        'agentCouncil', ${messages.metadata} -> 'agentCouncil',
        'agentDispatch', ${messages.metadata} -> 'agentDispatch',
        'compare', ${messages.metadata} -> 'compare',
        'groupMemberAnchor', ${messages.metadata} -> 'groupMemberAnchor',
        'isSupervisor', ${messages.metadata} -> 'isSupervisor',
        'orchestrationRole', ${messages.metadata} -> 'orchestrationRole',
        'scope', ${messages.metadata} -> 'scope',
        'signal', ${messages.metadata} -> 'signal',
        'subAgentId', ${messages.metadata} -> 'subAgentId'
      ))`,
      parentId: messages.parentId,
      role: messages.role,
      threadId: messages.threadId,
      toolCallId: messagePlugins.toolCallId,
      tools: sql<Pick<ChatToolPayload, 'id' | 'result_msg_id'>[] | null>`case
        when jsonb_typeof(${messages.tools}) = 'array' then (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'id', tool.value -> 'id', 'result_msg_id', tool.value -> 'result_msg_id'
          )) order by tool.position)
          from jsonb_array_elements(${messages.tools}) with ordinality as tool(value, position)
        )
      end`,
    })
    .from(messages)
    .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(and(scope, inArray(messages.messageGroupId, groupIds)))
    .orderBy(asc(messages.createdAt), asc(messages.id));

  const byGroup = new Map<string, UIChatMessage[]>();
  for (const row of rows) {
    if (!row.messageGroupId) continue;
    const group = byGroup.get(row.messageGroupId) ?? [];
    group.push({
      agentId: row.agentId ?? undefined,
      content: '',
      createdAt: row.createdAt.getTime(),
      groupId: row.groupId ?? undefined,
      id: row.id,
      metadata: row.metadata,
      parentId: row.parentId ?? undefined,
      role: row.role as UIChatMessage['role'],
      threadId: row.threadId,
      tool_call_id: row.toolCallId ?? undefined,
      tools: row.tools?.map((tool) => ({
        ...tool,
        apiName: '',
        arguments: '',
        identifier: '',
        type: 'default',
      })),
      updatedAt: row.createdAt.getTime(),
    });
    byGroup.set(row.messageGroupId, group);
  }
  return new Map(groupIds.map((id) => [id, getActiveUserMessageIds(byGroup.get(id) ?? [])]));
};

const toSnapshot = (m: UIChatMessage) => ({
  content: m.content,
  createdAt: m.createdAt,
  id: m.id,
  model: m.model,
  provider: m.provider,
  role: m.role,
});

/**
 * Build one MessageGroup node from its hydrated members:
 * - compressedGroup: `pinnedMessages` (favorite=true) and `compressedMessages`
 *   parsed through conversation-flow (e.g. into assistantGroup display nodes)
 * - compareGroup: `children` with basic info
 */
export const buildMessageGroupNode = (
  group: MessageGroupRow,
  plan: MessageGroupHydrationPlan,
  messageMap: Map<string, UIChatMessage>,
  stateRows: Map<string, CompressedStateRow> = new Map(),
  activeSelectionUserIds?: ReadonlySet<string>,
): UIChatMessage => {
  const records = plan.recordsByGroup.get(group.id) ?? [];
  const hydrated = plan.hydratedByGroup.get(group.id) ?? [];
  const threadId = resolveGroupThreadId(records);
  const groupMsgs = hydrated
    .map((record) => messageMap.get(record.id))
    .filter(Boolean) as UIChatMessage[];

  if (group.type !== MessageGroupType.Compression) {
    return {
      children: groupMsgs.map(toSnapshot),
      createdAt: group.createdAt,
      id: group.id,
      role: 'compareGroup',
      topicId: group.topicId,
      updatedAt: group.updatedAt,
    } as unknown as UIChatMessage;
  }

  const pinnedMessages = records
    .filter((record) => record.favorite === true)
    .map((record) => messageMap.get(record.id))
    .filter(Boolean)
    .map((m) => toSnapshot(m!));
  // `hydrated` is a suffix of `records`, so the omitted members lead it.
  const omitted = records.slice(0, records.length - hydrated.length);
  const compressedToolSelections = omitted.flatMap((record) => {
    if (
      record.inScope === false ||
      !record.toolSelection ||
      (activeSelectionUserIds && !activeSelectionUserIds.has(record.id))
    )
      return [];
    const { agentId, selectedToolIds } = record.toolSelection;
    const ids = selectedToolIds.filter(isNonEmptyString);
    return ids.length > 0 ? [{ agentId, selectedToolIds: ids }] : [];
  });
  // Omitted members that carry runtime state, as flat `tool` rows (plugin +
  // state, no content) ahead of the hydrated slice. Every released client's
  // selectors already restore state from flat tool rows in `compressedMessages`,
  // and the compressed history view does not render `tool` rows.
  const stateMessages = (plan.stateByGroup.get(group.id) ?? [])
    .map((record) => stateRows.get(record.id))
    .filter(Boolean)
    .map((row) => ({
      content: '',
      createdAt: row!.createdAt,
      id: row!.id,
      plugin: {
        apiName: row!.apiName,
        identifier: row!.identifier,
        type: row!.type,
      },
      pluginState: row!.state,
      role: 'tool',
      updatedAt: row!.updatedAt,
    })) as unknown as UIChatMessage[];

  return {
    compressedMessages: [...stateMessages, ...parse(groupMsgs).flatList],
    ...(omitted.length > 0 && {
      compressedOmittedIds: omitted.map((record) => record.id),
      compressedTurnCount:
        records.filter((record) => record.role === 'user').length || records.length,
    }),
    ...(compressedToolSelections.length > 0 && { compressedToolSelections }),
    content: group.content,
    createdAt: group.createdAt,
    id: group.id,
    // The group's real last member, for parent-child linking in conversation-flow.
    lastMessageId: records.at(-1)?.id,
    metadata: group.metadata,
    pinnedMessages,
    role: 'compressedGroup',
    // Lets a compaction reading the page tell its own conversation's summaries
    // from those of the parent rows a thread shows.
    ...(threadId !== undefined && { threadId }),
    topicId: group.topicId,
    updatedAt: group.updatedAt,
  } as unknown as UIChatMessage;
};
