import { messagePlugins, messages, topics } from '@lobechat/database/schemas';
import { and, asc, count, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

/** Messages returned per page when the caller does not ask for a size. */
export const DEFAULT_TRAJECTORY_PAGE_SIZE = 40;
/** Upper bound on one page, so a single tool result stays a bounded read. */
export const MAX_TRAJECTORY_PAGE_SIZE = 80;
/** Character budget of one page; a page ends early once it is spent. */
const PAGE_CHAR_BUDGET = 24_000;
/** Per-field caps: enough to see what a step did, not the whole payload. */
const USER_CONTENT_CHARS = 2000;
const ASSISTANT_CONTENT_CHARS = 1500;
const TOOL_RESULT_CHARS = 600;
const TOOL_ARGUMENT_CHARS = 600;
/** Distinct tools listed in the overview. */
const OVERVIEW_TOOL_LIMIT = 20;

export interface TopicTrajectoryScope {
  /** The reviewed agent; a topic owned by another agent is refused. */
  agentId: string;
  userId: string;
  workspaceId?: string;
}

export interface ReadTopicTrajectoryInput {
  /** Offset into the trajectory, from the previous page's `nextCursor`. */
  cursor?: number;
  /** Page size, clamped to {@link MAX_TRAJECTORY_PAGE_SIZE}. */
  limit?: number;
  /** Start reading at this message (inclusive), e.g. the user message that began the turn. */
  sinceMessageId?: string;
  /** The thread to read; omitted reads the topic's main line. */
  threadId?: string;
  topicId: string;
  /** Stop reading at this message (inclusive), e.g. the turn's final assistant reply. */
  untilMessageId?: string;
}

export interface TrajectoryToolCall {
  arguments?: string;
  name: string;
}

export interface TrajectoryMessage {
  content: string;
  /** Set on tool results that failed. */
  error?: string;
  id: string;
  role: string;
  /** Tool calls an assistant message made. */
  toolCalls?: TrajectoryToolCall[];
  /** Tool a tool-result message answers. */
  toolName?: string;
  /** True when content or arguments were cut to the per-field cap. */
  truncated?: boolean;
}

export interface TrajectoryOverview {
  /** Most used tools in the range, by call count. */
  tools: { calls: number; failed: number; name: string }[];
  /** Messages in the whole selected range. */
  totalMessages: number;
  /** Tool calls in the whole selected range. */
  totalToolCalls: number;
}

export interface TopicTrajectoryPage {
  cursor: number;
  messages: TrajectoryMessage[];
  /** Offset for the next page; `null` once the range is read to the end. */
  nextCursor: number | null;
  /** Only on the first page: the shape of the whole range. */
  overview?: TrajectoryOverview;
  topicId: string;
}

const clip = (value: string, max: number) =>
  value.length > max ? { text: `${value.slice(0, max)}…`, truncated: true } : { text: value };

const toolName = (identifier?: string | null, apiName?: string | null) =>
  [identifier, apiName].filter(Boolean).join('/') || 'tool';

const stringifyError = (error: unknown): string | undefined => {
  if (error === null || error === undefined) return undefined;
  if (typeof error === 'string') return clip(error, 300).text;
  if (typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return clip(error.message, 300).text;
  }

  return clip(JSON.stringify(error), 300).text;
};

const renderToolCalls = (tools: unknown): { calls: TrajectoryToolCall[]; truncated: boolean } => {
  if (!Array.isArray(tools)) return { calls: [], truncated: false };

  let truncated = false;
  const calls = tools.flatMap((tool): TrajectoryToolCall[] => {
    if (!tool || typeof tool !== 'object') return [];
    const { apiName, arguments: args, identifier } = tool as Record<string, unknown>;
    const name = toolName(
      typeof identifier === 'string' ? identifier : undefined,
      typeof apiName === 'string' ? apiName : undefined,
    );
    if (typeof args !== 'string' || !args) return [{ name }];

    const clipped = clip(args, TOOL_ARGUMENT_CHARS);
    if (clipped.truncated) truncated = true;

    return [{ arguments: clipped.text, name }];
  });

  return { calls, truncated };
};

/**
 * Reads a topic's run as compact, paginated steps for extracting a reusable workflow.
 *
 * Why this exists: skill synthesis used to embed the first 40 messages of a turn into the
 * prompt, so a turn with hundreds of tool calls only ever showed the workflow's opening. The
 * skill-management agent now reads the whole range itself, page by page, through this reader.
 *
 * Use when:
 * - A skill-management run needs the full tool sequence and final product of a topic or turn
 *
 * Expects:
 * - `scope.userId` owns the topic and `scope.agentId` is the agent it belongs to; any other
 *   topic resolves to `undefined`, so a run cannot read conversations outside its scope
 *
 * Returns:
 * - One page of messages with per-field caps, the overview on the first page, and the next
 *   cursor; `undefined` when the topic is missing or out of scope
 */
export const readTopicTrajectory = async (
  db: LobeChatDatabase,
  scope: TopicTrajectoryScope,
  input: ReadTopicTrajectoryInput,
): Promise<TopicTrajectoryPage | undefined> => {
  const [topic] = await db
    .select({ agentId: topics.agentId, id: topics.id })
    .from(topics)
    .where(
      and(
        eq(topics.id, input.topicId),
        eq(topics.userId, scope.userId),
        scope.workspaceId ? eq(topics.workspaceId, scope.workspaceId) : isNull(topics.workspaceId),
        notTrashed(topics.isDeleted),
      ),
    )
    .limit(1);

  if (!topic) return undefined;
  // Legacy topics have no agent column; their messages still belong to this user.
  if (topic.agentId && topic.agentId !== scope.agentId) return undefined;

  const boundary = async (messageId: string | undefined) => {
    if (!messageId) return undefined;
    const [row] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.topicId, topic.id),
          eq(messages.userId, scope.userId),
        ),
      )
      .limit(1);

    return row?.createdAt;
  };

  const [since, until] = await Promise.all([
    boundary(input.sinceMessageId),
    boundary(input.untilMessageId),
  ]);

  const rangeWhere = and(
    eq(messages.topicId, topic.id),
    eq(messages.userId, scope.userId),
    input.threadId ? eq(messages.threadId, input.threadId) : isNull(messages.threadId),
    notTrashed(messages.isDeleted),
    since ? gte(messages.createdAt, since) : undefined,
    until ? lte(messages.createdAt, until) : undefined,
  );

  const cursor = Math.max(0, Math.floor(input.cursor ?? 0));
  const limit = Math.min(
    MAX_TRAJECTORY_PAGE_SIZE,
    Math.max(1, Math.floor(input.limit ?? DEFAULT_TRAJECTORY_PAGE_SIZE)),
  );

  // One extra row tells whether another page follows without a second count query.
  const rows = await db
    .select({
      apiName: messagePlugins.apiName,
      content: messages.content,
      error: messagePlugins.error,
      id: messages.id,
      identifier: messagePlugins.identifier,
      role: messages.role,
      tools: messages.tools,
    })
    .from(messages)
    .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(rangeWhere)
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .offset(cursor)
    .limit(limit + 1);

  const page: TrajectoryMessage[] = [];
  let spent = 0;

  for (const row of rows.slice(0, limit)) {
    const cap =
      row.role === 'user'
        ? USER_CONTENT_CHARS
        : row.role === 'tool'
          ? TOOL_RESULT_CHARS
          : ASSISTANT_CONTENT_CHARS;
    const content = clip((row.content ?? '').trim(), cap);
    const { calls, truncated: argsTruncated } =
      row.role === 'assistant' ? renderToolCalls(row.tools) : { calls: [], truncated: false };
    const message: TrajectoryMessage = {
      content: content.text,
      id: row.id,
      role: row.role,
      ...(calls.length ? { toolCalls: calls } : {}),
      ...(row.role === 'tool' ? { toolName: toolName(row.identifier, row.apiName) } : {}),
      ...(row.role === 'tool' && stringifyError(row.error)
        ? { error: stringifyError(row.error) }
        : {}),
      ...(content.truncated || argsTruncated ? { truncated: true } : {}),
    };

    const size = JSON.stringify(message).length;
    // Always return at least one message, so a single oversized step cannot stall paging.
    if (page.length > 0 && spent + size > PAGE_CHAR_BUDGET) break;
    page.push(message);
    spent += size;
  }

  const consumed = page.length;
  const hasMore = consumed < rows.length;

  let overview: TrajectoryOverview | undefined;
  if (cursor === 0) {
    const [[totals], toolRows] = await Promise.all([
      db
        .select({ total: count(messages.id) })
        .from(messages)
        .where(rangeWhere),
      db
        .select({
          apiName: messagePlugins.apiName,
          calls: count(messagePlugins.id),
          failed: sql<number>`COUNT(${messagePlugins.id}) FILTER (WHERE ${messagePlugins.error} IS NOT NULL)`,
          identifier: messagePlugins.identifier,
        })
        .from(messages)
        .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(rangeWhere)
        .groupBy(messagePlugins.identifier, messagePlugins.apiName)
        .orderBy(desc(count(messagePlugins.id))),
    ]);

    overview = {
      totalMessages: Number(totals?.total ?? 0),
      totalToolCalls: toolRows.reduce((sum, row) => sum + Number(row.calls), 0),
      tools: toolRows.slice(0, OVERVIEW_TOOL_LIMIT).map((row) => ({
        calls: Number(row.calls),
        failed: Number(row.failed),
        name: toolName(row.identifier, row.apiName),
      })),
    };
  }

  return {
    cursor,
    messages: page,
    nextCursor: hasMore ? cursor + consumed : null,
    ...(overview ? { overview } : {}),
    topicId: topic.id,
  };
};
