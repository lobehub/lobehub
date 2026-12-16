import { AGENT_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
import type { AgentKnowledgeSpaceItem } from '@lobechat/types';
import { and, asc, desc, eq, inArray, isNull, not, sql } from 'drizzle-orm';

import {
  agentDocuments,
  agents,
  agentsKnowledgeBases,
  documents,
  knowledgeBases,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { isDedicatedToAgentWhere } from '../../utils/agentDocumentsOwnership';
import { AGENT_SPACE_TYPE } from '../../utils/agentSpaceOwnership';
import { notTrashed } from '../../utils/softDelete';
import { buildWorkspaceWhere } from '../../utils/workspace';

const DEFAULT_MIGRATION_BATCH_SIZE = 200;

type Db = LobeChatDatabase | Transaction;

/**
 * Documents the agent wrote for itself through the ordinary create path: the
 * same rows `AgentDocumentRepository.createWithTx` files into the space.
 *
 * Narrower than `isDedicatedToAgentWhere`: managed skill files (SKILL.md,
 * scripts, versions) are dedicated to the agent too, but they are its
 * configuration, not its output, and stay out of the space.
 */
const isOrdinaryDocumentOf = (agentId: string) =>
  and(
    eq(documents.sourceType, AGENT_DOCUMENT_SOURCE_TYPE),
    // `starts_with`, not LIKE: agent ids contain `_`, a LIKE wildcard.
    sql`starts_with(${documents.source}, ${`agent-document://${agentId}/`})`,
  )!;

export interface AgentSpaceMigrationResult {
  /** No dedicated document of this agent is left outside its space. */
  done: boolean;
  /**
   * Managed skill files taken back out of the space by this batch. An earlier
   * migration filed them in; they split from their bundle there.
   */
  ejected: number;
  /** Documents moved into the space by this batch. */
  migrated: number;
  /** Another batch held the agent's lock, so this one did nothing. */
  skipped: boolean;
}

/**
 * Owns the knowledge base dedicated to one agent and moves its documents in at runtime.
 *
 * Ownership lives in `knowledge_bases.type` + `settings.owner`, and the agent reaches
 * its space through a disabled `agents_knowledge_bases` row. None of that is a database
 * constraint, so uniqueness per agent is enforced here with an advisory lock.
 *
 * Migration only fills `documents.knowledge_base_id`. `agent_documents` stays the read
 * path, so a half-migrated agent behaves exactly like an unmigrated one.
 */
export class AgentSpaceRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * Finds the space of an agent visible to the caller, without creating one.
   */
  async findId(agentId: string, db: Db = this.db): Promise<string | undefined> {
    const [space] = await db
      .select({ id: knowledgeBases.id })
      .from(agentsKnowledgeBases)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, agentsKnowledgeBases.knowledgeBaseId))
      .innerJoin(agents, eq(agents.id, agentsKnowledgeBases.agentId))
      .where(
        and(
          eq(agentsKnowledgeBases.agentId, agentId),
          // The mount is keyed by agent alone, so the caller's access comes from the agent.
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
          eq(knowledgeBases.type, AGENT_SPACE_TYPE),
          sql`${knowledgeBases.settings} -> 'owner' ->> 'id' = ${agentId}`,
        ),
      )
      .limit(1);

    return space?.id;
  }

  /**
   * Lists the spaces of every agent visible to the caller, most recently edited agent first.
   */
  async list(): Promise<AgentKnowledgeSpaceItem[]> {
    return this.db
      .select({
        agentId: agents.id,
        avatar: agents.avatar,
        backgroundColor: agents.backgroundColor,
        description: agents.description,
        id: knowledgeBases.id,
        title: agents.title,
      })
      .from(agentsKnowledgeBases)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, agentsKnowledgeBases.knowledgeBaseId))
      .innerJoin(agents, eq(agents.id, agentsKnowledgeBases.agentId))
      .where(
        and(
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
          // A trashed agent's space waits in the bin with it.
          notTrashed(agents.isDeleted),
          // A space keeps its own visibility, so listing it needs access to both.
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            knowledgeBases,
          ),
          eq(knowledgeBases.type, AGENT_SPACE_TYPE),
          sql`${knowledgeBases.settings} -> 'owner' ->> 'id' = ${agents.id}`,
        ),
      )
      .orderBy(desc(agents.updatedAt));
  }

  /**
   * Returns the agent's space, creating it on first use.
   *
   * Returns:
   * - The knowledge base id, or undefined when the agent is not visible to the caller.
   */
  async ensure(agentId: string): Promise<string | undefined> {
    return (
      (await this.findId(agentId)) ?? this.db.transaction((trx) => this.ensureWithTx(trx, agentId))
    );
  }

  /**
   * Same as {@link ensure}, inside a caller-owned transaction so a document insert
   * and its space commit together.
   */
  async ensureWithTx(trx: Transaction, agentId: string): Promise<string | undefined> {
    await trx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`agentSpace:${agentId}`})::bigint)`,
    );

    // Re-check under the lock: the previous holder may have just created it.
    const existingId = await this.findId(agentId, trx);
    if (existingId) return existingId;

    const [agent] = await trx
      .select({
        title: agents.title,
        userId: agents.userId,
        visibility: agents.visibility,
        workspaceId: agents.workspaceId,
      })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
        ),
      )
      .limit(1);
    if (!agent) return undefined;

    const owner = { userId: agent.userId, workspaceId: agent.workspaceId };
    const [space] = await trx
      .insert(knowledgeBases)
      .values({
        ...owner,
        name: agent.title || agentId,
        settings: { owner: { id: agentId, type: AGENT_SPACE_TYPE } },
        type: AGENT_SPACE_TYPE,
        visibility: agent.visibility,
      })
      .returning({ id: knowledgeBases.id });

    // Disabled: the space must never join the agent's RAG sources.
    await trx
      .insert(agentsKnowledgeBases)
      .values({ ...owner, agentId, enabled: false, knowledgeBaseId: space.id });

    return space.id;
  }

  /**
   * Moves one batch of the agent's ordinary documents into its space, and takes
   * managed skill files that an earlier migration filed there back out.
   *
   * Use when:
   * - An agent runs or its documents are opened. Callers repeat until `done`; a
   *   repeat after completion is a cheap no-op, which also picks up documents
   *   written by older server versions.
   *
   * Expects:
   * - The caller has already authorized access to `agentId`.
   *
   * Returns:
   * - Progress for this batch. Never waits for a concurrent batch of the same agent.
   */
  async migrateBatch(
    agentId: string,
    limit = DEFAULT_MIGRATION_BATCH_SIZE,
  ): Promise<AgentSpaceMigrationResult> {
    return this.db.transaction(async (trx) => {
      const lockKey = `agentSpaceMigration:${agentId}`;
      const { rows } = await trx.execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(hashtext(${lockKey})::bigint) AS locked`,
      );
      if (!rows[0]?.locked) return { done: false, ejected: 0, migrated: 0, skipped: true };

      const existingSpaceId = await this.findId(agentId, trx);
      const ejected = existingSpaceId
        ? await this.ejectSkillFilesWithTx(trx, agentId, existingSpaceId, limit)
        : 0;

      const candidates = await trx
        .select({ id: documents.id })
        .from(agentDocuments)
        .innerJoin(documents, eq(documents.id, agentDocuments.documentId))
        .where(
          and(
            // Soft-deleted bindings are included so a restored document is already in place.
            eq(agentDocuments.agentId, agentId),
            isNull(documents.knowledgeBaseId),
            isOrdinaryDocumentOf(agentId),
          ),
        )
        .orderBy(asc(documents.id))
        .limit(limit);

      const ejectDone = ejected < limit;

      // Agents without dedicated documents never get an empty space.
      if (candidates.length === 0) {
        return { done: ejectDone, ejected, migrated: 0, skipped: false };
      }

      const spaceId = existingSpaceId ?? (await this.ensureWithTx(trx, agentId));
      if (!spaceId) return { done: false, ejected, migrated: 0, skipped: true };

      const migrated = await trx
        .update(documents)
        // Explicit `updatedAt` bypasses `$onUpdate`: moving a document is not an edit.
        .set({ knowledgeBaseId: spaceId, updatedAt: documents.updatedAt as unknown as Date })
        .where(
          and(
            inArray(
              documents.id,
              candidates.map(({ id }) => id),
            ),
            isNull(documents.knowledgeBaseId),
          ),
        )
        .returning({ id: documents.id });

      return {
        done: ejectDone && candidates.length < limit,
        ejected,
        migrated: migrated.length,
        skipped: false,
      };
    });
  }

  /**
   * Takes this agent's managed skill files out of its own space.
   *
   * The first runtime migration (behind `agent_knowledge_space`) moved every
   * dedicated document, skill files included. A SKILL.md in the space is split
   * from its bundle and reads as an orphan there, so it goes back to no library.
   * Only the agent's own space is cleared: a library the user filed the file
   * into, and anything that is not this agent's skill file, stay where they are.
   */
  private async ejectSkillFilesWithTx(
    trx: Transaction,
    agentId: string,
    spaceId: string,
    limit: number,
  ): Promise<number> {
    const misfiled = await trx
      .select({ id: documents.id })
      .from(agentDocuments)
      .innerJoin(documents, eq(documents.id, agentDocuments.documentId))
      .where(
        and(
          eq(agentDocuments.agentId, agentId),
          eq(documents.knowledgeBaseId, spaceId),
          isDedicatedToAgentWhere(agentId),
          not(isOrdinaryDocumentOf(agentId)),
        ),
      )
      .orderBy(asc(documents.id))
      .limit(limit);
    if (misfiled.length === 0) return 0;

    const ejected = await trx
      .update(documents)
      .set({ knowledgeBaseId: null, updatedAt: documents.updatedAt as unknown as Date })
      .where(
        and(
          inArray(
            documents.id,
            misfiled.map(({ id }) => id),
          ),
          eq(documents.knowledgeBaseId, spaceId),
        ),
      )
      .returning({ id: documents.id });

    return ejected.length;
  }
}
