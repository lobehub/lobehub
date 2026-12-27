import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import { documents, works, workVersions } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/** A document Work, with the agent to credit when its first version made the document. */
export interface DocumentCreatorCandidate {
  agentId: string | null;
  documentId: string | null;
  workId: string;
}

/**
 * Records the agent behind documents written before `created_by_agent_id` was
 * filled in. The evidence is the document's Work: a run that made a document
 * registered it with a first version of `created`. A Work that starts with an
 * update is an agent editing somebody's document and says nothing about who
 * made it. Writes only that column, and only while it is still null.
 */
export class DocumentCreatorBackfillRepository {
  constructor(private db: LobeChatDatabase) {}

  /** The next document Works after `cursor`, by id. `agentId` is null where nothing can be credited. */
  nextBatch = (cursor: string, limit: number): Promise<DocumentCreatorCandidate[]> =>
    this.db
      .select({
        agentId: sql<string | null>`CASE
          WHEN ${workVersions.changeType} = 'created'
          THEN COALESCE(${workVersions.agentId}, ${works.originAgentId})
        END`,
        documentId: works.resourceId,
        workId: works.id,
      })
      .from(works)
      .leftJoin(workVersions, and(eq(workVersions.workId, works.id), eq(workVersions.version, 1)))
      .where(and(eq(works.type, 'document'), gt(works.id, cursor)))
      .orderBy(asc(works.id))
      .limit(limit);

  /** The candidates whose document still names no agent. */
  plan = async (batch: DocumentCreatorCandidate[]) => {
    const agentByDocument = new Map(
      batch.flatMap(({ agentId, documentId }) =>
        agentId && documentId ? [[documentId, agentId] as const] : [],
      ),
    );
    if (agentByDocument.size === 0) return [];

    const rows = await this.db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(inArray(documents.id, [...agentByDocument.keys()]), isNull(documents.createdByAgentId)),
      );

    return rows.map(({ id }) => ({ agentId: agentByDocument.get(id)!, documentId: id }));
  };

  /** Writes the agents; returns how many documents were still without one. */
  apply = async (creators: { agentId: string; documentId: string }[]): Promise<number> => {
    if (creators.length === 0) return 0;

    const values = sql.join(
      creators.map(({ agentId, documentId }) => sql`(${documentId}::text, ${agentId}::text)`),
      sql`, `,
    );
    // Raw SQL keeps `updated_at` as it is: who made a document is not an edit of it.
    const result = await this.db.execute(sql`
      UPDATE documents AS d
      SET created_by_agent_id = c.agent_id
      FROM (VALUES ${values}) AS c(document_id, agent_id)
      WHERE d.id = c.document_id AND d.created_by_agent_id IS NULL
      RETURNING d.id
    `);
    // node-postgres returns `{ rows }`; other drivers return the rows themselves.
    if (Array.isArray(result)) return result.length;
    return 'rows' in result && Array.isArray(result.rows) ? result.rows.length : 0;
  };
}
