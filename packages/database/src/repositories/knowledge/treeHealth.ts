import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';

import { MAX_DOCUMENT_PARENT_WALK_DEPTH } from '../../models/document';
import { documents, files, knowledgeBaseFiles, nextDocumentUpdatedAt } from '../../schemas';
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
 * A library holds its own rows (`knowledge_base_id`) and the pages derived from
 * files filed into it (`knowledge_base_files`): an uploaded file's page carries
 * no `knowledge_base_id`, yet it is listed in the library and strands the same
 * way. A page whose parent sits in another library the same file is filed in is
 * placed there, not stranded here, and is left alone.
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
    WITH RECURSIVE library_file AS (
      SELECT knowledge_base_files.file_id
      FROM knowledge_base_files
      WHERE knowledge_base_files.knowledge_base_id = ${knowledgeBaseId}
    ),
    member AS (
      SELECT documents.id, documents.parent_id, documents.file_id, documents.title, documents.filename
      FROM documents
      WHERE (
          documents.knowledge_base_id = ${knowledgeBaseId}
          OR documents.file_id IN (SELECT library_file.file_id FROM library_file)
        )
        AND ${scope}
    ),
    reachable (id) AS (
      SELECT member.id
      FROM member
      WHERE member.parent_id IS NULL
      UNION
      SELECT member.id
      FROM member
      JOIN reachable ON member.parent_id = reachable.id
    ),
    candidate AS (
      SELECT
        member.id,
        member.parent_id,
        member.title,
        member.filename,
        EXISTS (
          SELECT 1
          FROM documents parent
          WHERE parent.id = member.parent_id
            AND (
              parent.knowledge_base_id = ${knowledgeBaseId}
              OR parent.file_id IN (SELECT library_file.file_id FROM library_file)
            )
        ) AS parent_present,
        member.file_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM documents parent
            JOIN knowledge_base_files other
              ON other.knowledge_base_id = parent.knowledge_base_id
            WHERE parent.id = member.parent_id
              AND parent.id <> member.id
              AND other.file_id = member.file_id
              AND other.knowledge_base_id <> ${knowledgeBaseId}
          ) AS filed_elsewhere
      FROM member
      LEFT JOIN reachable ON reachable.id = member.id
      WHERE reachable.id IS NULL
    ),
    broken AS (
      SELECT candidate.id, candidate.parent_id, candidate.title, candidate.filename, candidate.parent_present
      FROM candidate
      WHERE NOT candidate.filed_elsewhere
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
          or(
            eq(documents.knowledgeBaseId, params.knowledgeBaseId),
            inArray(
              documents.fileId,
              tx
                .select({ fileId: knowledgeBaseFiles.fileId })
                .from(knowledgeBaseFiles)
                .where(eq(knowledgeBaseFiles.knowledgeBaseId, params.knowledgeBaseId)),
            ),
          ),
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
