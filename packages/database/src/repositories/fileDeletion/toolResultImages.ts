import type { SQL } from 'drizzle-orm';
import { and, eq, inArray, isNotNull, notExists, or, sql } from 'drizzle-orm';

import {
  documents,
  files,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  works,
  workVersions,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { buildWorkspaceWhere } from '../../utils/workspace';

/**
 * Tool-result images are files an agent's tool returned (a Claude Code `Read`
 * on an image file), referenced only from that tool call's
 * `message_plugins.state.images[].fileId`. No foreign key ties them to the
 * message, so deleting the message leaves them counted toward storage until a
 * purge removes them explicitly.
 */

/** Messages whose tool-result images a delete is about to orphan. */
export interface ToolResultImageScope {
  agentIds?: string[];
  messageIds?: string[];
  sessionIds?: string[];
  topicIds?: string[];
}

/**
 * Ids of the tool-result images the matching messages' tool calls show.
 * Trashed messages match too: they are exactly what a purge is about to delete.
 */
export const findToolResultImageFileIds = async (
  db: LobeChatDatabase,
  owner: { userId: string; workspaceId?: string },
  scope: ToolResultImageScope,
): Promise<string[]> => {
  const { agentIds = [], messageIds = [], sessionIds = [], topicIds = [] } = scope;
  const matches = [
    messageIds.length > 0 ? inArray(messages.id, messageIds) : undefined,
    topicIds.length > 0 ? inArray(messages.topicId, topicIds) : undefined,
    sessionIds.length > 0 ? inArray(messages.sessionId, sessionIds) : undefined,
    agentIds.length > 0 ? inArray(messages.agentId, agentIds) : undefined,
    agentIds.length > 0
      ? inArray(
          messages.topicId,
          db.select({ id: topics.id }).from(topics).where(inArray(topics.agentId, agentIds)),
        )
      : undefined,
  ].filter(Boolean);
  if (matches.length === 0) return [];

  const rows = await db
    .select({ images: sql<unknown>`${messagePlugins.state} -> 'images'` })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(
      and(
        or(...matches),
        buildWorkspaceWhere({ ...owner, includeTrashed: true }, messages),
        sql`jsonb_typeof(${messagePlugins.state} -> 'images') = 'array'`,
      ),
    );

  const ids = new Set<string>();
  for (const { images } of rows) {
    for (const image of images as { fileId?: unknown }[]) {
      if (typeof image?.fileId === 'string') ids.add(image.fileId);
    }
  }
  return [...ids];
};

/**
 * Whether a tool call names any file. Exactly the condition of the partial
 * `message_plugins_*_with_files_idx` indexes, spelled without bind parameters:
 * Postgres uses them only for a query that repeats it. Without it, a lookup
 * reads the full `state` (whole tool outputs) of every tool call the owner has.
 */
const toolCallNamesFile = sql`(${messagePlugins.state} ? 'images' OR ${messagePlugins.state} ? 'fileId')`;

/**
 * Whether no tool call in the file's owner scope shows a `files` row (a copied
 * conversation keeps its images, trashed ones may come back) and no Work version
 * names it (a collection or file Work outlives its conversation).
 */
export const fileNotShownByToolCallOrWork = (trx: Pick<Transaction, 'select'>) => {
  const sameScope = (table: typeof messagePlugins | typeof works) =>
    or(
      eq(table.userId, files.userId),
      and(isNotNull(files.workspaceId), eq(table.workspaceId, files.workspaceId)),
    );
  const listsFile = (list: SQL) =>
    sql`${list} @> jsonb_build_array(jsonb_build_object('fileId', ${files.id}))`;

  return and(
    notExists(
      trx
        .select({ id: messagePlugins.id })
        .from(messagePlugins)
        .where(
          and(
            sameScope(messagePlugins),
            toolCallNamesFile,
            or(
              listsFile(sql`${messagePlugins.state} -> 'images'`),
              sql`${messagePlugins.state} ->> 'fileId' = ${files.id}`,
            ),
          ),
        ),
    ),
    notExists(
      trx
        .select({ id: workVersions.id })
        .from(workVersions)
        .innerJoin(works, eq(works.id, workVersions.workId))
        .where(
          and(
            sameScope(works),
            or(
              sql`${workVersions.metadata} ->> 'fileId' = ${files.id}`,
              sql`${workVersions.metadata} -> 'collection' ->> 'coverFileId' = ${files.id}`,
              listsFile(sql`${workVersions.metadata} -> 'collection' -> 'items'`),
            ),
          ),
        ),
    ),
  );
};

/** Whether no message attachment or document holds a `files` row. */
export const fileNotAttachedOrParsed = (trx: Transaction) =>
  and(
    notExists(
      trx
        .select({ id: messagesFiles.fileId })
        .from(messagesFiles)
        .where(eq(messagesFiles.fileId, files.id)),
    ),
    notExists(
      trx.select({ id: documents.id }).from(documents).where(eq(documents.fileId, files.id)),
    ),
  );

const textArray = (values: string[]) =>
  sql`${`{${values.map((value) => `"${value.replaceAll(/["\\]/g, '\\$&')}"`).join(',')}}`}::text[]`;

const rowsOf = <Row>(result: unknown): Row[] =>
  Array.isArray(result) ? (result as Row[]) : ((result as { rows?: Row[] }).rows ?? []);

/**
 * Of `fileIds`, all owned by `owner`, the ones a tool call or Work version in
 * that owner's scope shows: the batched form of
 * {@link fileNotShownByToolCallOrWork}. The correlated predicate re-reads the
 * owner's tool calls once per file; this reads them once for the whole set,
 * which keeps an interactive list or delete of hundreds of files cheap.
 *
 * Each owner column is its own plain `=` filter, never an `OR`, so Postgres
 * uses the `message_plugins` / `works` owner indexes. The tool calls also repeat
 * the partial index's condition (see {@link toolCallNamesFile}).
 */
export const findFileIdsShownByToolCallOrWork = async (
  db: Pick<Transaction, 'execute'>,
  owner: { userId: string; workspaceId?: string | null },
  fileIds: string[],
): Promise<Set<string>> => {
  const shown = new Set<string>();
  if (fileIds.length === 0) return shown;

  const ids = textArray([...new Set(fileIds)]);
  const scopes = [
    {
      plugin: sql`${messagePlugins.userId} = ${owner.userId}`,
      work: sql`${works.userId} = ${owner.userId}`,
    },
    ...(owner.workspaceId
      ? [
          {
            plugin: sql`${messagePlugins.workspaceId} = ${owner.workspaceId}`,
            work: sql`${works.workspaceId} = ${owner.workspaceId}`,
          },
        ]
      : []),
  ];

  for (const scope of scopes) {
    const plugins = await db.execute(sql`
      SELECT DISTINCT shown.file_id FROM ${messagePlugins}
      CROSS JOIN LATERAL (
        SELECT image ->> 'fileId' AS file_id
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(${messagePlugins.state} -> 'images') = 'array'
            THEN ${messagePlugins.state} -> 'images' ELSE '[]'::jsonb END
        ) AS image
        UNION ALL
        SELECT ${messagePlugins.state} ->> 'fileId'
      ) AS shown
      WHERE ${scope.plugin} AND ${toolCallNamesFile} AND shown.file_id = ANY(${ids})
    `);
    const workRows = await db.execute(sql`
      SELECT DISTINCT shown.file_id FROM ${works}
      JOIN ${workVersions} ON ${workVersions.workId} = ${works.id}
      CROSS JOIN LATERAL (
        SELECT ${workVersions.metadata} ->> 'fileId' AS file_id
        UNION ALL
        SELECT ${workVersions.metadata} -> 'collection' ->> 'coverFileId'
        UNION ALL
        SELECT item ->> 'fileId'
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(${workVersions.metadata} -> 'collection' -> 'items') = 'array'
            THEN ${workVersions.metadata} -> 'collection' -> 'items' ELSE '[]'::jsonb END
        ) AS item
      ) AS shown
      WHERE ${scope.work} AND shown.file_id = ANY(${ids})
    `);
    for (const row of [
      ...rowsOf<{ file_id: string | null }>(plugins),
      ...rowsOf<{ file_id: string | null }>(workRows),
    ]) {
      if (row.file_id) shown.add(row.file_id);
    }
  }
  return shown;
};
