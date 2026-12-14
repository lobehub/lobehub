import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';

import { MAX_DOCUMENT_PARENT_WALK_DEPTH } from '../../models/document';
import { documents, files, nextDocumentUpdatedAt } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

export interface KnowledgeTreeHealth {
  cycle: { id: string; name: string }[];
  orphan: { id: string; name: string; parentId: string }[];
  /** Every row the library root cannot reach, children of the tops included. */
  unreachable: number;
}

interface TreeHealthParams {
  knowledgeBaseId: string;
  /** The caller's document read scope (`buildWorkspaceWhere(…, documents)`). */
  scope: SQL;
}

/**
 * Rows of one library that no walk from the library root can reach, split by
 * what strands them: a `parent_id` naming a row this library does not hold
 * (`orphan`), or a parent chain that only points at itself (`cycle`, a
 * one-row loop included). Either way the row — and everything under it — is
 * missing from every level of the tree while still sitting in the database,
 * which is what made the 2026-12-13 folder read as "nothing was imported".
 *
 * `unreachable` counts every row below those tops, children included, so a
 * banner can say how much is hidden rather than how many repairs are pending.
 * The root walk uses `UNION`; the parent walk carries its path and stops at the
 * first row it has already visited (plus a depth cap): an inspection that hung
 * on a stored cycle could not be used to find the very thing it looks for, and
 * one that went round the loop to the cap for every row below it would cost
 * `rows × 512`.
 */
export const inspectDocumentTree = async (
  db: LobeChatDatabase,
  { knowledgeBaseId, scope }: TreeHealthParams,
): Promise<KnowledgeTreeHealth> => {
  const result = await db.execute(sql`
    WITH RECURSIVE reachable (id) AS (
      SELECT documents.id
      FROM documents
      WHERE documents.knowledge_base_id = ${knowledgeBaseId}
        AND documents.parent_id IS NULL
        AND ${scope}
      UNION
      SELECT documents.id
      FROM documents
      JOIN reachable ON documents.parent_id = reachable.id
      WHERE documents.knowledge_base_id = ${knowledgeBaseId}
        AND ${scope}
    ),
    broken AS (
      SELECT
        documents.id,
        documents.parent_id,
        documents.title,
        documents.filename,
        EXISTS (
          SELECT 1
          FROM documents parent
          WHERE parent.id = documents.parent_id
            AND parent.knowledge_base_id = ${knowledgeBaseId}
        ) AS parent_present
      FROM documents
      LEFT JOIN reachable ON reachable.id = documents.id
      WHERE documents.knowledge_base_id = ${knowledgeBaseId}
        AND ${scope}
        AND reachable.id IS NULL
    ),
    walk (origin, id, parent_id, path) AS (
      SELECT broken.id, broken.id, broken.parent_id, ARRAY[broken.id::text]
      FROM broken
      UNION ALL
      SELECT walk.origin, parent.id, parent.parent_id, walk.path || parent.id::text
      FROM documents parent
      JOIN walk ON parent.id = walk.parent_id
      WHERE parent.id::text <> ALL (walk.path)
        AND cardinality(walk.path) < ${MAX_DOCUMENT_PARENT_WALK_DEPTH}
    ),
    cycle_member AS (
      SELECT DISTINCT walk.origin AS id FROM walk WHERE walk.parent_id = walk.origin
    )
    SELECT
      broken.id AS id,
      broken.parent_id AS parent_id,
      broken.title AS title,
      broken.filename AS filename,
      broken.parent_present AS parent_present,
      cycle_member.id IS NOT NULL AS in_cycle
    FROM broken
    LEFT JOIN cycle_member ON cycle_member.id = broken.id
  `);

  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as {
    filename: string | null;
    id: string;
    in_cycle: boolean;
    parent_id: string | null;
    parent_present: boolean;
    title: string | null;
  }[];

  const cycle: KnowledgeTreeHealth['cycle'] = [];
  const orphan: KnowledgeTreeHealth['orphan'] = [];

  for (const row of rows) {
    const name = row.title ?? row.filename ?? row.id;
    if (row.in_cycle) {
      cycle.push({ id: row.id, name });
    } else if (row.parent_id && !row.parent_present) {
      // A parent this library does not hold. Anything else unreachable hangs
      // below one of these tops or below a cycle and comes back with it.
      orphan.push({ id: row.id, name, parentId: row.parent_id });
    }
  }

  return { cycle, orphan, unreachable: rows.length };
};

/**
 * Detach the rows that strand a library, so its root renders again without one
 * manual move per row. Orphans lose a parent this library does not hold; every
 * member of a loop loses its parent too, because breaking one link of a stored
 * loop is not something SQL can pick out without walking it. Children keep
 * their parent and come back with it.
 */
export const reRootUnreachableDocuments = async (
  db: LobeChatDatabase,
  params: TreeHealthParams,
): Promise<{ repaired: number }> => {
  const { cycle, orphan } = await inspectDocumentTree(db, params);
  const ids = [...new Set([...cycle.map((row) => row.id), ...orphan.map((row) => row.id)])];
  if (ids.length === 0) return { repaired: 0 };

  await db.transaction(async (tx) => {
    const moved = await tx
      .update(documents)
      .set({ parentId: null, updatedAt: nextDocumentUpdatedAt() })
      .where(
        and(
          eq(documents.knowledgeBaseId, params.knowledgeBaseId),
          inArray(documents.id, ids),
          params.scope,
        ),
      )
      .returning({ fileId: documents.fileId });

    // A library note keeps its placement on its mirror file too (the move path
    // writes both); leaving the file under the old parent would keep the row
    // filed there wherever the tree is read from the file side.
    const fileIds = moved.flatMap((row) => (row.fileId ? [row.fileId] : []));
    if (fileIds.length > 0) {
      await tx.update(files).set({ parentId: null }).where(inArray(files.id, fileIds));
    }
  });

  return { repaired: ids.length };
};
