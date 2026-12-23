import { omitToolWorkRegistration } from '@lobechat/agent-runtime';
import { parse } from '@lobechat/conversation-flow';
import type { UIChatMessage } from '@lobechat/types';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import type { MessageModel } from '@/database/models/message';
import { messages } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import { RUNTIME_HISTORY_WINDOW } from '@/server/modules/AgentRuntime/historyWindow';

import { FileService } from '../file';
import { resolveMessageFileUrls } from '../message/resolveMessageFileUrls';
import { messageScope, readSelectedHistory, type Row, type SpineSource } from './spineRows';
import { fenced } from './state';

/** `MessageService.createCompressionGroup` stores this until a summary exists. */
const UNFINISHED_SUMMARY = '...';

export interface HistoryReader {
  messageModel: Pick<MessageModel, 'queryByIds' | 'queryMessageGroupNodes'>;
  /** Rows the admission already read from this topic, file URLs still unsigned. */
  prior?: UIChatMessage[];
  resolveUrl: Parameters<typeof resolveMessageFileUrls>[1];
}

/** A conversation without files needs no file storage at all. */
export function fileUrls(...scope: ConstructorParameters<typeof FileService>) {
  let files: FileService | undefined;
  return (file: Parameters<HistoryReader['resolveUrl']>[0]) =>
    (files ??= new FileService(...scope)).getFileAccessUrl(file);
}

const time = (value: Date | number | string) => new Date(value).getTime();

/**
 * Groups whose summary describes something the selected branch does not contain.
 *
 * A summary speaks for the branch only when that branch runs through the group
 * to its end. Regenerating or branching from a message before the compression
 * point leaves members hanging below the branch point: they are later history
 * the user has walked away from, so the branch reads its own messages instead.
 */
async function abandonedGroups(turn: SpineSource, chain: Row[], groupIds: string[]) {
  const tail = new Map<string, number>();
  for (const [index, row] of chain.entries())
    if (row.messageGroupId && row.role !== 'tool') tail.set(row.messageGroupId, index);
  const first = Math.min(...groupIds.map((id) => tail.get(id) ?? 0));
  const selected = chain.map((row, position) => ({ id: row.id, position }));
  const scope = and(
    messageScope(turn),
    eq(messages.topicId, turn.row.topicId!),
    notTrashed(messages.isDeleted),
  );
  const found = await turn.db
    .select({
      id: messages.messageGroupId,
      position: sql<number>`max(below.position)`.mapWith(Number),
    })
    .from(messages)
    .innerJoin(
      sql`(WITH RECURSIVE chosen AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(selected)}::jsonb) AS c(id text,position integer)
      ), below(id,position) AS (
        SELECT ${messages.id},chosen.position FROM ${messages} JOIN chosen ON ${messages.parentId}=chosen.id
          WHERE chosen.position>=${first} AND ${scope}
            AND NOT EXISTS (SELECT 1 FROM chosen own WHERE own.id=${messages.id})
        UNION
        SELECT ${messages.id},below.position FROM ${messages} JOIN below ON ${messages.parentId}=below.id
          WHERE ${scope} AND NOT EXISTS (SELECT 1 FROM chosen own WHERE own.id=${messages.id})
      ) SELECT id,position FROM below) AS below`,
      sql`below.id=${messages.id}`,
    )
    .where(and(inArray(messages.messageGroupId, groupIds), ne(messages.role, 'tool')))
    .groupBy(messages.messageGroupId);
  return new Set(
    found.flatMap(({ id, position }) => (id && position >= (tail.get(id) ?? 0) ? [id] : [])),
  );
}

async function summaries(turn: SpineSource, reader: HistoryReader, chain: Row[]) {
  const ids = [...new Set(chain.flatMap((row) => row.messageGroupId ?? []))];
  if (!ids.length) return [];
  const nodes = await reader.messageModel.queryMessageGroupNodes(
    turn.row.topicId!,
    undefined,
    undefined,
    undefined,
    { allowShareVisitor: true, skipCompressedMembers: true, viewModelPluginState: true },
  );
  const finished = nodes.filter(
    (node) =>
      ids.includes(node.id) &&
      node.role === 'compressedGroup' &&
      node.content &&
      node.content !== UNFINISHED_SUMMARY,
  );
  if (!finished.length) return [];
  const abandoned = await abandonedGroups(
    turn,
    chain,
    finished.map((node) => node.id),
  );
  return finished.filter((node) => !abandoned.has(node.id));
}

/** The same bounded window as the legacy runtime: whole chunks leave the head,
 * and the remainder starts at a round. */
function window(rows: Row[]) {
  const { pageSize, stableHeadChunkSize: chunk } = RUNTIME_HISTORY_WINDOW;
  if (rows.length <= pageSize) return rows;
  const kept = rows.slice(Math.ceil((rows.length - pageSize) / chunk) * chunk);
  const start = kept.findIndex((row) => row.role === 'user');
  return start > 0 ? kept.slice(start) : kept;
}

type Link = Pick<Row, 'id' | 'parentId' | 'threadId'>;

/** Bodies for chosen links, in their order, as the legacy runtime reads them. */
export async function readRows(
  links: Link[],
  { messageModel, resolveUrl }: Pick<HistoryReader, 'messageModel' | 'resolveUrl'>,
  reused: UIChatMessage[] = [],
): Promise<UIChatMessage[]> {
  const known = new Set(reused.map((row) => row.id));
  const missing = links.filter(({ id }) => !known.has(id)).map(({ id }) => id);
  const loaded = await messageModel.queryByIds(missing, {
    allowShareVisitor: true,
    viewModelPluginState: true,
  });
  const resolved = await resolveMessageFileUrls([...reused, ...loaded], resolveUrl);
  const bodies = new Map(resolved.map((row) => [row.id, omitToolWorkRegistration(row)]));
  return links.map(({ id, parentId, threadId }) => ({
    ...(bodies.get(id) ?? fenced()),
    parentId: parentId ?? undefined,
    threadId,
  })) as UIChatMessage[];
}

/** A summary is dated at its newest member, and precedes a verbatim row of the
 * same millisecond. Never put it between a call and its result. */
export function placeSummaries(rows: UIChatMessage[], groups: UIChatMessage[]) {
  const result = [...rows];
  for (const group of [...groups].sort((a, b) => time(a.createdAt) - time(b.createdAt))) {
    let at = result.findIndex(
      (row) => row.role !== 'compressedGroup' && time(row.createdAt) >= time(group.createdAt),
    );
    if (at < 0) at = result.length;
    while (result[at]?.role === 'tool') at++;
    result.splice(at, 0, group);
  }
  return result;
}

/**
 * The selected branch in the shape the legacy runtime reads it: full rows for
 * what is still verbatim, one node per compression group for the rest.
 */
export async function readHistoryRows(
  turn: SpineSource,
  reader: HistoryReader,
  selectedHead?: string,
): Promise<UIChatMessage[]> {
  const chain = await readSelectedHistory(turn, selectedHead);
  if (!chain.length) return [];
  const groups = await summaries(turn, reader, chain);
  const summarized = new Set(groups.map((group) => group.id));
  const links = window(chain.filter((row) => !summarized.has(row.messageGroupId ?? '')));

  const prior = new Map(reader.prior?.map((row) => [row.id, row]));
  const reused = links.flatMap(({ id, updatedAt }) => {
    const row = prior.get(id);
    return row && time(row.updatedAt) === time(updatedAt) ? [row] : [];
  });
  return placeSummaries(await readRows(links, reader, reused), groups);
}

/**
 * Apply the conversation rules (task, verify and callback cards, sub-agent
 * identity, member anchors) to a branch that has already been chosen. Each
 * stretch between summaries is one chain, so no row can be mistaken for an
 * unselected sibling or for a side thread.
 */
export function flattenHistory(rows: UIChatMessage[]): UIChatMessage[] {
  const result: UIChatMessage[] = [];
  let segment: UIChatMessage[] = [];
  const flush = () => {
    if (!segment.length) return;
    const ids = new Set(segment.map((row) => row.id));
    const chain = segment.map((row, index) => {
      const { activeBranchIndex: _branch, ...metadata } = (row.metadata ?? {}) as Record<
        string,
        unknown
      >;
      return {
        ...row,
        metadata: row.metadata ? metadata : row.metadata,
        parentId: row.parentId && ids.has(row.parentId) ? row.parentId : segment[index - 1]?.id,
        threadId: undefined,
      } as UIChatMessage;
    });
    result.push(...parse(chain).flatList);
    segment = [];
  };
  for (const row of rows) {
    if (row.role !== 'compressedGroup') {
      segment.push(row);
      continue;
    }
    flush();
    result.push(row);
  }
  flush();
  return result;
}
