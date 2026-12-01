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

/**
 * Whether nothing shows a tool-result `files` row anymore: no tool call or Work
 * version (see {@link fileNotShownByToolCallOrWork}), and no message attachment
 * or document.
 */
export const toolResultFileUnreferenced = (trx: Transaction) =>
  and(
    fileNotShownByToolCallOrWork(trx),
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
