import { and, inArray, type SQL, sql } from 'drizzle-orm';

import { MAX_DOCUMENT_PARENT_WALK_DEPTH } from '../../models/document';
import { documents, files } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { notAgentShareDocument } from '../../utils/documentVisibility';
import { notAgentShareFile } from '../../utils/fileVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';

export interface FolderPathScope {
  /** A public agent must not learn the names of its caller's private folders. */
  callerAgentVisibility?: 'private' | 'public' | null;
  userId: string;
  workspaceId?: string;
}

interface FindFolderPathsParams {
  /** File and document ids, mixed. */
  ids: string[];
  /** Only name folders of these knowledge bases. Omit to use the ones each item is filed in. */
  knowledgeBaseIds?: string[];
}

/**
 * Folder of each item, from the library root and with a trailing slash
 * (`okx/spot/`), keyed by the id that was asked for. One query for the whole
 * batch, whatever its size or depth.
 *
 * An id is left out when the item sits at the root, and also when its folder
 * cannot be traced all the way up: a parent that is trashed, private to someone
 * else, or in another library, or a chain that loops. Half a path would read as
 * a real location, and naming the hidden part would leak it.
 */
export const findFolderPaths = async (
  db: LobeChatDatabase,
  scope: FolderPathScope,
  { ids, knowledgeBaseIds }: FindFolderPathsParams,
): Promise<Map<string, string>> => {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0 || knowledgeBaseIds?.length === 0) return new Map();

  const documentScope = and(
    buildWorkspaceWhere(scope, documents),
    notAgentShareDocument(documents.metadata),
  ) as SQL;
  const fileScope = and(
    buildWorkspaceWhere(scope, files),
    notAgentShareFile(files.metadata),
  ) as SQL;

  // A file's own row decides where it is listed, so its page follows it here too.
  const result = await db.execute(sql`
    WITH RECURSIVE item (id, parent_id, knowledge_base_id) AS (
      SELECT files.id::text, files.parent_id::text, knowledge_base_files.knowledge_base_id::text
      FROM files
      LEFT JOIN knowledge_base_files ON knowledge_base_files.file_id = files.id
      WHERE ${inArray(files.id, uniqueIds)} AND ${fileScope}
      UNION
      SELECT
        documents.id::text,
        COALESCE(files.parent_id, documents.parent_id)::text,
        COALESCE(knowledge_base_files.knowledge_base_id, documents.knowledge_base_id)::text
      FROM documents
      LEFT JOIN files ON files.id = documents.file_id
      LEFT JOIN knowledge_base_files ON knowledge_base_files.file_id = documents.file_id
      WHERE ${inArray(documents.id, uniqueIds)} AND ${documentScope}
    ),
    walk (id, knowledge_base_id, next_id, path, visited) AS (
      SELECT item.id, item.knowledge_base_id, item.parent_id, ''::text, ARRAY[]::text[]
      FROM item
      WHERE item.parent_id IS NOT NULL
        ${
          knowledgeBaseIds
            ? sql`AND item.knowledge_base_id IN (${sql.join(
                knowledgeBaseIds.map((id) => sql`${id}`),
                sql`, `,
              )})`
            : sql``
        }
      UNION ALL
      SELECT
        walk.id,
        walk.knowledge_base_id,
        documents.parent_id::text,
        COALESCE(NULLIF(documents.title, ''), documents.filename, 'Untitled') || '/' || walk.path,
        walk.visited || documents.id::text
      FROM walk
      JOIN documents ON documents.id = walk.next_id
      WHERE documents.knowledge_base_id IS NOT DISTINCT FROM walk.knowledge_base_id
        AND documents.id::text <> ALL (walk.visited)
        AND cardinality(walk.visited) < ${MAX_DOCUMENT_PARENT_WALK_DEPTH}
        AND ${documentScope}
    )
    SELECT walk.id AS id, walk.path AS path FROM walk WHERE walk.next_id IS NULL
  `);

  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as {
    id: string;
    path: string;
  }[];

  return new Map(rows.map(({ id, path }) => [id, path]));
};
