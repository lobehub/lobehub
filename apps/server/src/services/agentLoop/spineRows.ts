import { resolveHistoryCount } from '@lobechat/mecha';
import type { TopicTranscriptMessage } from '@lobechat/types';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { selectInlineToolResults } from '@/database/utils/inlineToolResults';
import { notTrashed } from '@/database/utils/softDelete';

import type { HistoryOmissions } from './historyOmissions';
import { fenced, type LockedTurn } from './state';
import { threadedSpine } from './threadScope';

export const selectionVersion = sql<string>`${messages}.xmin::text || '/' || coalesce(${messagePlugins}.xmin::text, '')`;

type Options = {
  actor: string;
  projection: 'messages' | 'todos';
  chain: SQL;
  extend: boolean;
  head: string;
  inheritedBoundary: boolean;
  limit: number;
  omissions: boolean;
  where: SQL;
  versions?: Map<string, string>;
};

export type Row = Pick<
  TopicTranscriptMessage,
  'id' | 'threadId' | 'parentId' | 'content' | 'role' | 'provider' | 'toolCallId'
> & {
  // Read raw JSON here. The projection validates it before sending any tool calls.
  metadata: unknown;
  agentId?: string | null;
  model?: string | null;
  pluginType?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
  tools: unknown;
  todo?: unknown;
  images?: unknown;
  activatedTools?: unknown;
  apiName?: string | null;
  identifier?: string | null;
  selectionVersion?: string;
  ownRow?: boolean;
  privateReasoning?: boolean;
  privateSignature?: boolean;
};

// Before the first successful todo write of a turn, reuse precisely the
// selected chain and inline result rules. Keep message bodies, arguments,
// attachments and arbitrary plugin state out of this lookup.
function columns({ actor, omissions, versions, projection }: Options) {
  const todos = projection === 'todos';
  return {
    ...(versions && { selectionVersion }),
    ...(omissions && {
      ownRow: sql<boolean>`${messages.userId} = ${actor}`,
      privateReasoning: sql<boolean>`coalesce(jsonb_exists(${messages.reasoning}, 'content'), false)`,
      privateSignature: sql<boolean>`coalesce(jsonb_exists(${messages.reasoning}, 'signature'), false)`,
    }),
    ...(!todos && {
      agentId: messages.agentId,
      model: messages.model,
      pluginType: messagePlugins.type,
      createdAt: messages.createdAt,
      updatedAt: messages.updatedAt,
      activatedTools: sql<unknown>`CASE WHEN ${messages.role}='tool' AND ${messagePlugins.userId}=${actor}
        AND ${messagePlugins.identifier}='lobe-activator' AND ${messagePlugins.apiName}='activateTools'
        AND ${messagePlugins.workspaceId} IS NOT DISTINCT FROM ${messages.workspaceId}
        THEN ${messagePlugins.state}->'activatedTools' END`,
      images: sql<unknown>`CASE WHEN ${messages.role}='tool'
        AND ${messagePlugins.userId}=${messages.userId}
        AND ${messagePlugins.workspaceId} IS NOT DISTINCT FROM ${messages.workspaceId}
        THEN ${messagePlugins.state}->'images' END`,
    }),
    apiName: messagePlugins.apiName,
    identifier: messagePlugins.identifier,
    ...(todos && {
      todo: sql<unknown>`CASE WHEN ${messages.role}='tool'
        AND ${messagePlugins.userId}=${messages.userId}
        AND ${messagePlugins.workspaceId} IS NOT DISTINCT FROM ${messages.workspaceId}
        AND ${messagePlugins.identifier}='lobe-agent'
        AND ${messagePlugins.error} IS NULL
        AND coalesce(${messages.metadata}->'loopAction'->>'status',${messagePlugins.state}->>'status','completed')
          IN ('completed','success')
        THEN ${messagePlugins.state}->'todos' END`,
    }),
    content: todos ? sql<null>`null::text` : messages.content,
    id: messages.id,
    metadata: todos ? sql<null>`null::jsonb` : messages.metadata,
    parentId: messages.parentId,
    provider: messages.provider,
    role: messages.role,
    threadId: messages.threadId,
    toolCallId: messagePlugins.toolCallId,
    tools: todos
      ? sql<unknown>`CASE WHEN jsonb_typeof(${messages.tools})='array' THEN
      (SELECT jsonb_agg(jsonb_build_object('id',item->'id','result_msg_id',item->'result_msg_id') ORDER BY ord)
       FROM jsonb_array_elements(${messages.tools}) WITH ORDINALITY AS calls(item,ord)) END`
      : messages.tools,
  };
}

// The chain is newest first. Only a result inside the window can pull in
// its parent. Do not extend an orphan to an unrelated older assistant.
function completesExchange(history: Row[], limit: number) {
  const parent = history.at(-1);
  if (parent?.role !== 'assistant' || !Array.isArray(parent.tools)) return false;
  const calls = new Set(parent.tools.map((call) => call?.id ?? ''));
  for (let i = limit - 1; i >= 0 && history[i].role === 'tool'; i--) {
    if (calls.has(history[i].toolCallId ?? '')) return true;
  }
  return false;
}

async function readSpine(db: LobeChatDatabase, options: Options): Promise<Row[]> {
  const { chain, extend, head, limit, versions, where } = options;
  const rows = await db
    .select({
      ...columns(options),
      parentId: sql<string | null>`spine.parent_id`,
    })
    .from(messages)
    .innerJoin(sql`(${chain}) AS spine`, sql`spine.id=${messages.id}`)
    .leftJoin(messagePlugins, eq(messages.id, messagePlugins.id))
    .where(where);

  const byId = new Map(rows.map((row) => [row.id, row]));
  let current = byId.get(head);
  if (!current) fenced();
  const selected: Row[] = [];
  while (current) {
    selected.push(current);
    byId.delete(current.id);
    if (!current.parentId || (selected.length >= limit && (!extend || current.role !== 'tool')))
      break;
    current = byId.get(current.parentId);
    if (!current && selected.length < limit) fenced();
  }
  if (selected.length > limit && !completesExchange(selected, limit)) selected.length = limit;
  selected.reverse();
  const result = extend ? await withInlineResults(db, options, selected) : selected;
  if (versions) for (const row of result) versions.set(row.id, row.selectionVersion!);
  return result;
}

// Tool rows can be siblings of the next user message. The parent chain
// remains authoritative. Only incomplete exchanges need a supplemental
// lookup, batched across the entire selected history.
async function withInlineResults(db: LobeChatDatabase, options: Options, rows: Row[]) {
  const groups = new Map<string, { assistant: Row; retained: Row[]; candidates: Row[] }>();
  for (let i = 0; i < rows.length; i++) {
    const assistant = rows[i];
    if (
      assistant.role !== 'assistant' ||
      !Array.isArray(assistant.tools) ||
      !assistant.tools.length
    )
      continue;
    let end = i + 1;
    while (end < rows.length && rows[end].role === 'tool') end++;
    if (end - i - 1 >= assistant.tools.length) continue;
    // A source on another thread is an explicit boundary. An off-spine
    // child on that thread may have been written after the branch point.
    if (rows[end] ? rows[end].threadId !== assistant.threadId : options.inheritedBoundary) continue;
    groups.set(assistant.id, { assistant, retained: rows.slice(i + 1, end), candidates: [] });
  }
  if (!groups.size) return rows;
  const roots = Array.from(groups.values(), ({ assistant }) => ({
    id: assistant.id,
    thread_id: assistant.threadId,
    depth: (assistant.tools as unknown[]).length,
  }));
  // Direct results and consecutive tool links are both valid. A foreign
  // topic, a trashed row or a thread change stops the walk at that edge.
  const walk = sql`WITH RECURSIVE walk(root,id,thread_id,remaining) AS (
    SELECT r.id,r.id,r.thread_id,r.depth FROM jsonb_to_recordset(${JSON.stringify(roots)}::jsonb)
      AS r(id text,thread_id text,depth integer)
    UNION ALL
    SELECT walk.root,${messages.id},walk.thread_id,walk.remaining-1
    FROM walk JOIN ${messages} ON ${messages.parentId}=walk.id
    WHERE walk.remaining>0 AND ${messages.role}='tool'
      AND ${messages.threadId} IS NOT DISTINCT FROM walk.thread_id AND ${options.where}
  ) SELECT root,id FROM walk WHERE id<>root`;
  const candidates = await db
    .select({ ...columns(options), root: sql<string>`inline_result.root` })
    .from(messages)
    .innerJoin(sql`(${walk}) inline_result`, sql`inline_result.id=${messages.id}`)
    .innerJoin(
      messagePlugins,
      and(
        eq(messagePlugins.id, messages.id),
        eq(messagePlugins.userId, messages.userId),
        sql`${messagePlugins.workspaceId} IS NOT DISTINCT FROM ${messages.workspaceId}`,
      ),
    )
    .where(options.where)
    .orderBy(messages.createdAt, messages.id);
  for (const row of candidates) groups.get(row.root)?.candidates.push(row);

  const after = new Map<string, Row[]>();
  for (const { assistant, retained, candidates } of groups.values()) {
    const extra = selectInlineToolResults(assistant, retained, candidates);
    if (extra.length) after.set(retained.at(-1)?.id ?? assistant.id, extra);
  }
  return after.size ? rows.flatMap((row) => [row, ...(after.get(row.id) ?? [])]) : rows;
}

export type SpineSource = {
  db: LockedTurn['db'];
  historyOmissions?: HistoryOmissions;
  /** Captured by manual compression only. Never part of the persisted Plan. */
  selectionVersions?: Map<string, string>;
  /** Empty standalone previews can expose only the explicit source, even if a tool. */
  sourceOnly?: boolean;
  /** An empty thread may inherit its selected source, never the source's later children. */
  inheritedBoundary?: boolean;
  row: Pick<LockedTurn['row'], 'topicId' | 'userId' | 'workspaceId'> &
    Partial<Pick<LockedTurn['row'], 'appContext' | 'id' | 'startedAt' | 'threadId'>>;
  state: Pick<LockedTurn['state'], 'agentShare' | 'branchId' | 'historyCount' | 'child'>;
};

export const messageScope = ({ row }: SpineSource) =>
  row.workspaceId
    ? eq(messages.workspaceId, row.workspaceId)
    : and(eq(messages.userId, row.userId), isNull(messages.workspaceId));

/** Walk the chosen parent chain in the database. In particular, sibling
 * regenerations and other workspace topics never enter the model request. */
export async function readSelectedHistory(
  turn: SpineSource,
  {
    selectedHead,
    projection = 'messages',
  }: {
    selectedHead?: string;
    projection?: Options['projection'];
  },
) {
  const { db, row, state } = turn;
  const { topicId } = row;
  const head = selectedHead ?? row.appContext?.sourceMessageId;
  if (!topicId || !head) fenced();
  const extended = !!state.branchId || !!selectedHead;
  // A preview head has no new user message yet. A real send includes that
  // message in addition to the configured number of historical messages.
  const count = selectedHead ? state.historyCount : resolveHistoryCount(state.historyCount);
  const limit = Math.max(
    selectedHead ? 0 : 1,
    Math.min(turn.sourceOnly ? 1 : 2147483647, count ?? 2147483647),
  );
  if (!limit) return { extended, head, rows: [], topicId };
  if (state.child && !row.threadId) fenced();
  const where = and(
    messageScope(turn),
    eq(messages.topicId, topicId),
    notTrashed(messages.isDeleted),
    state.child
      ? eq(messages.threadId, row.threadId!)
      : row.threadId
        ? undefined
        : isNull(messages.threadId),
  )!;
  // A history limit may land halfway through parallel results. Extend only
  // along the authorized parent chain, through the remaining tool rows and
  // their assistant. A matching call ID on a sibling is never a parent.
  const extend = extended && !turn.sourceOnly;
  const chain =
    row.threadId && !state.child
      ? threadedSpine({ ...row, topicId }, row.threadId, head, limit, extend)
      : sql`WITH RECURSIVE chain(id,parent_id,kind,depth,path) AS (
    SELECT id,parent_id,role,1,ARRAY[id] FROM ${messages} WHERE ${where} AND id=${head}
    UNION ALL
    SELECT messages.id,messages.parent_id,messages.role,chain.depth+1,chain.path||messages.id
      FROM ${messages} JOIN chain ON messages.id=chain.parent_id
      WHERE ${where} AND NOT messages.id=ANY(chain.path)
        AND (chain.depth<${limit} OR
          (${extend} AND chain.kind='tool' AND messages.role IN ('tool','assistant')))
  ) SELECT id,parent_id FROM chain`;
  const rows = await readSpine(db, {
    actor: row.userId,
    projection,
    chain,
    extend,
    head,
    inheritedBoundary: !!turn.inheritedBoundary,
    limit,
    omissions: !!turn.historyOmissions,
    versions: turn.selectionVersions,
    where,
  });
  if (!extended && rows.at(-1)?.role !== 'user') fenced();
  return { extended, head, rows, topicId };
}
