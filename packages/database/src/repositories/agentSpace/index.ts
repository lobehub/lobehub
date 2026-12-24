import {
  AGENT_ARTIFACT_SOURCE_TYPES,
  AGENT_DOCUMENT_SOURCE_TYPE,
  AGENT_TOOL_RESULTS_DIR_NAME,
} from '@lobechat/const';
import type { AgentKnowledgeSpaceItem, AgentKnowledgeSpaceOwner } from '@lobechat/types';
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  max,
  ne,
  not,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';

import { DEFAULT_AGENT_DOCUMENT_BINDING } from '../../models/agentDocuments/defaultBinding';
import { PolicyLoad } from '../../models/agentDocuments/types';
import {
  agentDocuments,
  agents,
  agentsKnowledgeBases,
  DOCUMENT_FOLDER_TYPE,
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { isDedicatedToAgentWhere } from '../../utils/agentDocumentsOwnership';
import { AGENT_SPACE_TYPE, notDeletedFromAgentSpace } from '../../utils/agentSpaceOwnership';
import { notAgentShareDocument } from '../../utils/documentVisibility';
import { notAgentShareFile } from '../../utils/fileVisibility';
import {
  listedAgentWhere,
  normalizeInboxAgentMeta,
  resolveAgentLabel,
} from '../../utils/inboxAgent';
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
const isOrdinaryDocumentOf = (agentId: string | AnyPgColumn) =>
  and(
    eq(documents.sourceType, AGENT_DOCUMENT_SOURCE_TYPE),
    // `starts_with`, not LIKE: agent ids contain `_`, a LIKE wildcard.
    sql`starts_with(${documents.source}, 'agent-document://' || ${agentId} || '/')`,
  )!;

const agentIdentityColumns = {
  agentId: agents.id,
  avatar: agents.avatar,
  backgroundColor: agents.backgroundColor,
  description: agents.description,
  name: agents.name,
  slug: agents.slug,
  title: agents.title,
};

const toSpaceOwner = ({
  agentId,
  backgroundColor,
  description,
  ...agent
}: Pick<
  typeof agents.$inferSelect,
  'avatar' | 'backgroundColor' | 'description' | 'name' | 'slug' | 'title'
> & { agentId: string }): AgentKnowledgeSpaceOwner => ({
  agentId,
  avatar: normalizeInboxAgentMeta(agent).avatar,
  backgroundColor,
  description,
  title: resolveAgentLabel(agent, '') || null,
});

export interface AgentSpaceMigrationResult {
  /** Documents already in the space that this batch made readable by the agent. */
  adopted: number;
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
   * Lists every agent visible to the caller that has a library: one already built, or
   * documents that will be moved into one when it is opened. Most recently changed first.
   *
   * Migration runs per agent as agents are used, so listing built spaces alone would
   * hide every agent nobody has opened since.
   */
  async list(): Promise<AgentKnowledgeSpaceItem[]> {
    // Distinct: an agent can hold one binding per member for the same document.
    const liveBindings = this.db
      .selectDistinct({
        agentId: agentDocuments.agentId,
        documentId: agentDocuments.documentId,
      })
      .from(agentDocuments)
      .innerJoin(agents, eq(agents.id, agentDocuments.agentId))
      .where(and(buildWorkspaceWhere(this.scope(), agents), isNull(agentDocuments.deletedAt)))
      .as('live_bindings');

    const [listedAgents, filed, uploaded, waiting] = await Promise.all([
      this.db
        .select({
          ...agentIdentityColumns,
          spaceId: knowledgeBases.id,
          // A space keeps its own visibility, so listing it needs access to both.
          spaceVisible: sql<boolean | null>`${buildWorkspaceWhere(this.scope(), knowledgeBases)}`,
        })
        .from(agents)
        .leftJoin(
          knowledgeBases,
          and(
            eq(knowledgeBases.type, AGENT_SPACE_TYPE),
            sql`${knowledgeBases.settings} -> 'owner' ->> 'id' = ${agents.id}`,
            inArray(
              knowledgeBases.id,
              this.db
                .select({ id: agentsKnowledgeBases.knowledgeBaseId })
                .from(agentsKnowledgeBases)
                .where(eq(agentsKnowledgeBases.agentId, agents.id)),
            ),
          ),
        )
        .where(and(buildWorkspaceWhere(this.scope(), agents), listedAgentWhere()))
        .orderBy(desc(agents.updatedAt)),
      this.db
        .select({
          key: knowledgeBases.id,
          total: count(),
          updatedAt: max(documents.updatedAt),
        })
        .from(documents)
        .innerJoin(knowledgeBases, eq(knowledgeBases.id, documents.knowledgeBaseId))
        .where(
          and(
            eq(knowledgeBases.type, AGENT_SPACE_TYPE),
            buildWorkspaceWhere(this.scope(), knowledgeBases),
            this.listedDocumentWhere(),
            // A page backing a file is counted with the file.
            isNull(documents.fileId),
            notDeletedFromAgentSpace(this.db, documents),
          ),
        )
        .groupBy(knowledgeBases.id),
      this.db
        .select({
          key: knowledgeBases.id,
          // Distinct: more than one page can be derived from the same file.
          total: countDistinct(files.id),
          updatedAt: max(files.updatedAt),
        })
        .from(knowledgeBaseFiles)
        .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeBaseFiles.knowledgeBaseId))
        .innerJoin(files, eq(files.id, knowledgeBaseFiles.fileId))
        .leftJoin(documents, eq(documents.fileId, files.id))
        .where(
          and(
            eq(knowledgeBases.type, AGENT_SPACE_TYPE),
            buildWorkspaceWhere(this.scope(), knowledgeBases),
            buildWorkspaceWhere(this.scope(), files),
            notAgentShareFile(files.metadata),
            // A page in the agent's trash keeps its file row until it is purged.
            notDeletedFromAgentSpace(this.db, documents),
          ),
        )
        .groupBy(knowledgeBases.id),
      this.db
        .select({
          key: liveBindings.agentId,
          total: count(),
          updatedAt: max(documents.updatedAt),
        })
        .from(liveBindings)
        .innerJoin(documents, eq(documents.id, liveBindings.documentId))
        .where(
          and(
            isNull(documents.knowledgeBaseId),
            isOrdinaryDocumentOf(liveBindings.agentId),
            this.listedDocumentWhere(),
          ),
        )
        .groupBy(liveBindings.agentId),
    ]);

    const filedBySpace = new Map(filed.map((row) => [row.key, row]));
    const uploadedBySpace = new Map(uploaded.map((row) => [row.key, row]));
    const waitingByAgent = new Map(waiting.map((row) => [row.key, row]));

    return listedAgents
      .filter(
        ({ agentId, spaceId, spaceVisible }) =>
          (spaceId && spaceVisible) || (!spaceId && waitingByAgent.has(agentId)),
      )
      .map(({ spaceId, spaceVisible: _, ...agent }) => {
        const pending = waitingByAgent.get(agent.agentId);
        const parts = [
          pending,
          spaceId ? filedBySpace.get(spaceId) : undefined,
          spaceId ? uploadedBySpace.get(spaceId) : undefined,
        ].filter((part) => part !== undefined);
        const changes = parts.flatMap(({ updatedAt }) => (updatedAt ? [updatedAt.getTime()] : []));

        return {
          ...toSpaceOwner(agent),
          id: spaceId,
          itemCount: parts.reduce((sum, { total }) => sum + total, 0),
          pending: pending !== undefined,
          updatedAt: changes.length > 0 ? new Date(Math.max(...changes)) : null,
        };
      })
      .sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0));
  }

  /**
   * The identity a space is shown by, read from the agent so a rename or a new avatar
   * applies at once; the name stored on the space is only its creation-time copy.
   */
  async findOwner(agentId: string): Promise<AgentKnowledgeSpaceOwner | undefined> {
    const [agent] = await this.db
      .select(agentIdentityColumns)
      .from(agents)
      .where(and(eq(agents.id, agentId), buildWorkspaceWhere(this.scope(), agents)))
      .limit(1);

    return agent && toSpaceOwner(agent);
  }

  /**
   * Narrows search hits to what the searched libraries still offer an agent.
   *
   * Use when:
   * - A search index returned `documentIds` for `knowledgeBaseIds`; it also holds what an
   *   agent's library has in its trash.
   *
   * Expects:
   * - The caller has already authorized both lists.
   *
   * Returns:
   * - The documents at least one searched library still holds. Another agent that can read
   *   the document does not bring it back into the library it was deleted from.
   */
  async listSearchable(documentIds: string[], knowledgeBaseIds: string[]): Promise<string[]> {
    if (documentIds.length === 0 || knowledgeBaseIds.length === 0) return [];

    const offeredBy = (knowledgeBaseId: AnyPgColumn) =>
      and(
        inArray(knowledgeBaseId, knowledgeBaseIds),
        notDeletedFromAgentSpace(
          this.db,
          { id: documents.id, knowledgeBaseId },
          { agentReadable: true },
        ),
      );

    const rows = await this.db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          inArray(documents.id, documentIds),
          or(
            offeredBy(documents.knowledgeBaseId),
            exists(
              this.db
                .select({ one: sql`1` })
                .from(knowledgeBaseFiles)
                .where(
                  and(
                    eq(knowledgeBaseFiles.fileId, documents.fileId),
                    offeredBy(knowledgeBaseFiles.knowledgeBaseId),
                  ),
                ),
            ),
          ),
        ),
      );

    return rows.map(({ id }) => id);
  }

  private scope = () => ({ userId: this.userId, workspaceId: this.workspaceId });

  /**
   * Documents an agent's library counts, matching what `KnowledgeRepo` lists in it:
   * no folders, no archived tool results, nothing an Agent Share visitor produced.
   */
  private listedDocumentWhere = () => {
    const parent = alias(documents, 'parent_document');

    return and(
      buildWorkspaceWhere(this.scope(), documents),
      ne(documents.fileType, DOCUMENT_FOLDER_TYPE),
      notAgentShareDocument(documents.metadata),
      notExists(
        this.db
          .select({ one: sql`1` })
          .from(parent)
          .where(
            and(
              eq(parent.id, documents.parentId),
              eq(parent.filename, AGENT_TOOL_RESULTS_DIR_NAME),
              inArray(parent.sourceType, [...AGENT_ARTIFACT_SOURCE_TYPES]),
            ),
          ),
      ),
    );
  };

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
      if (!rows[0]?.locked)
        return { adopted: 0, done: false, ejected: 0, migrated: 0, skipped: true };

      const existingSpaceId = await this.findId(agentId, trx);
      const ejected = existingSpaceId
        ? await this.ejectSkillFilesWithTx(trx, agentId, existingSpaceId, limit)
        : 0;
      const adopted = existingSpaceId
        ? await this.adoptWithTx(trx, agentId, existingSpaceId, { limit })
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

      const existingDone = ejected < limit && adopted < limit;

      // Agents without dedicated documents never get an empty space.
      if (candidates.length === 0) {
        return { adopted, done: existingDone, ejected, migrated: 0, skipped: false };
      }

      const spaceId = existingSpaceId ?? (await this.ensureWithTx(trx, agentId));
      if (!spaceId) return { adopted, done: false, ejected, migrated: 0, skipped: true };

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
        adopted,
        done: existingDone && candidates.length < limit,
        ejected,
        migrated: migrated.length,
        skipped: false,
      };
    });
  }

  /**
   * The agent a library is dedicated to, or undefined for any other library.
   */
  async findAgentId(knowledgeBaseId: string): Promise<string | undefined> {
    const [space] = await this.db
      .select({ agentId: sql<string | null>`${knowledgeBases.settings} -> 'owner' ->> 'id'` })
      .from(knowledgeBases)
      .where(
        and(
          eq(knowledgeBases.id, knowledgeBaseId),
          eq(knowledgeBases.type, AGENT_SPACE_TYPE),
          buildWorkspaceWhere(this.scope(), knowledgeBases),
        ),
      )
      .limit(1);

    return space?.agentId ?? undefined;
  }

  /**
   * Makes documents a person put in the space readable by its agent.
   *
   * The agent reads through `agent_documents`, and only its own create path writes that
   * row. A page created in, or moved into, the space from the library would otherwise
   * sit there without the agent ever seeing it.
   *
   * Use when:
   * - A document was just created in or added to a library that may be an agent's space.
   *
   * Returns:
   * - How many documents were bound; 0 when the library is not an agent's space.
   */
  async adopt(knowledgeBaseId: string, documentIds: string[]): Promise<number> {
    if (documentIds.length === 0) return 0;
    const agentId = await this.findAgentId(knowledgeBaseId);
    if (!agentId) return 0;

    return this.adoptWithTx(this.db, agentId, knowledgeBaseId, { documentIds });
  }

  /**
   * Moves a document of the space to its agent's trash, where it can be restored.
   *
   * Deleting the row instead cascades to the binding, so a deletion in the library
   * would take the document from the agent with nothing left to recover.
   *
   * Expects:
   * - The caller has already authorized deleting `documentId`.
   *
   * Returns:
   * - Whether the document was in an agent's space. When false nothing was changed and
   *   the caller deletes it the ordinary way.
   */
  async trash(document: { id: string; knowledgeBaseId: string | null }): Promise<boolean> {
    if (!document.knowledgeBaseId) return false;
    const agentId = await this.findAgentId(document.knowledgeBaseId);
    if (!agentId) return false;

    await this.db.transaction(async (trx) => {
      // The trash is a state of the binding, so a document without one gets it first.
      await this.adoptWithTx(trx, agentId, document.knowledgeBaseId!, {
        documentIds: [document.id],
      });
      await trx
        .update(agentDocuments)
        .set({
          deletedAt: new Date(),
          deletedByAgentId: null,
          deletedByUserId: this.userId,
          policyLoad: PolicyLoad.DISABLED,
        })
        .where(
          and(
            eq(agentDocuments.agentId, agentId),
            eq(agentDocuments.documentId, document.id),
            isNull(agentDocuments.deletedAt),
          ),
        );
    });

    return true;
  }

  /**
   * Which of these documents live in an agent's space other than `exceptId`.
   *
   * Use when:
   * - Filing documents into another library, which would take them out of the space
   *   while the agent's binding keeps them readable by it.
   */
  async listFiledDocumentIds(documentIds: string[], exceptId?: string): Promise<string[]> {
    if (documentIds.length === 0) return [];

    const rows = await this.db
      .select({ id: documents.id })
      .from(documents)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, documents.knowledgeBaseId))
      .where(
        and(
          inArray(documents.id, documentIds),
          eq(knowledgeBases.type, AGENT_SPACE_TYPE),
          exceptId ? ne(knowledgeBases.id, exceptId) : undefined,
          buildWorkspaceWhere(this.scope(), documents),
        ),
      );

    return rows.map(({ id }) => id);
  }

  private async adoptWithTx(
    db: Db,
    agentId: string,
    spaceId: string,
    { documentIds, limit }: { documentIds?: string[]; limit?: number },
  ): Promise<number> {
    const unbound = db
      .select({
        createdAt: documents.createdAt,
        documentId: documents.id,
        updatedAt: documents.updatedAt,
        userId: documents.userId,
        workspaceId: documents.workspaceId,
      })
      .from(documents)
      .where(
        and(
          eq(documents.knowledgeBaseId, spaceId),
          documentIds ? inArray(documents.id, documentIds) : undefined,
          notAgentShareDocument(documents.metadata),
          // A deleted binding counts: the document is in the trash, not new.
          notExists(
            db
              .select({ one: sql`1` })
              .from(agentDocuments)
              .where(
                and(
                  eq(agentDocuments.agentId, agentId),
                  eq(agentDocuments.documentId, documents.id),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(documents.id));
    const rows = await (limit ? unbound.limit(limit) : unbound);
    if (rows.length === 0) return 0;

    const adopted = await db
      .insert(agentDocuments)
      .values(rows.map((row) => ({ ...DEFAULT_AGENT_DOCUMENT_BINDING, ...row, agentId })))
      .onConflictDoNothing()
      .returning({ id: agentDocuments.id });

    return adopted.length;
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
