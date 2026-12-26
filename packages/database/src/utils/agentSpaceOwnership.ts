import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { AgentAccess } from '../models/agentDocuments/types';
import { agentDocuments, documents, knowledgeBases } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';

type Db = LobeChatDatabase | Transaction;

/** `knowledge_bases.type` of the library dedicated to one agent. */
export const AGENT_SPACE_TYPE = 'agent';

/**
 * Matches the dedicated spaces of `agentIds`, by the same ownership marker
 * `AgentSpaceRepository` reads (`type` + `settings.owner.id`). Agent ids are
 * globally unique, so no scope predicate is needed to stay on the right rows.
 */
export const agentSpacesOf = (agentIds: string[]) =>
  and(
    eq(knowledgeBases.type, AGENT_SPACE_TYPE),
    inArray(sql<string>`${knowledgeBases.settings} -> 'owner' ->> 'id'`, agentIds),
  );

/**
 * Keeps a document its agent deleted out of that agent's space.
 *
 * Deleting an agent document only stamps the binding, so it can be restored; the
 * document row stays, in the space. Libraries the user filed the document into
 * are not the agent's to clean up and keep showing it.
 *
 * `agentReadable` also drops a document its agent may no longer read, for results that
 * are handed to an agent. A person still sees it listed, to switch it back on.
 */
export const notDeletedFromAgentSpace = (
  db: Db,
  document: { id: AnyPgColumn; knowledgeBaseId: AnyPgColumn },
  options: { agentReadable?: boolean } = {},
) => {
  // One agent can hold a binding per member, so a live one outweighs a deleted one.
  const ownerBindings = (state?: SQL) =>
    db
      .select({ one: sql`1` })
      .from(agentDocuments)
      .innerJoin(
        knowledgeBases,
        and(
          eq(knowledgeBases.id, document.knowledgeBaseId),
          eq(knowledgeBases.type, AGENT_SPACE_TYPE),
          sql`${knowledgeBases.settings} -> 'owner' ->> 'id' = ${agentDocuments.agentId}`,
        ),
      )
      .where(and(eq(agentDocuments.documentId, document.id), state));

  return or(
    notExists(ownerBindings()),
    exists(
      ownerBindings(
        and(
          isNull(agentDocuments.deletedAt),
          options.agentReadable
            ? sql`(${agentDocuments.accessSelf} & ${AgentAccess.READ}) <> 0`
            : undefined,
        ),
      ),
    ),
  );
};

/**
 * Member handover: the agent's space follows the agent to the recipient.
 *
 * Must run BEFORE `detachAgentKnowledgeMountsForRecipient`. Left with the
 * previous owner, a private space is invisible to the recipient, so its mount
 * is detached as "inaccessible"; the next write then creates a second space
 * while the agent's existing documents still point at the first one, which
 * dies with the previous owner's account.
 *
 * `clientId` is cleared because it is unique per (clientId, userId).
 */
export const rehomeAgentSpacesForRecipient = async (
  db: Db,
  params: { agentIds: string[]; fromUserId: string; recipientId: string },
): Promise<void> => {
  const { agentIds, fromUserId, recipientId } = params;
  if (agentIds.length === 0) return;

  await db
    .update(knowledgeBases)
    .set({ clientId: null, updatedAt: knowledgeBases.updatedAt, userId: recipientId })
    .where(and(agentSpacesOf(agentIds), eq(knowledgeBases.userId, fromUserId)));
};

/**
 * Cross-scope transfer (personal ↔ workspace): the agent's space moves with it.
 *
 * The space keeps only the documents that moved in the same transfer. A
 * document that stayed behind (associated content, or a dedicated file with
 * external consumers) is taken out of the space: a library in the target scope
 * cannot hold a row the target scope cannot see. Its `agent_documents` binding
 * decides on its own whether the agent still reaches it.
 *
 * Visibility mirrors the agent and task cascade in `transferAgents`: applied
 * only when landing in a workspace.
 */
export const moveAgentSpacesForScopeTransfer = async (
  db: Db,
  params: {
    agentIds: string[];
    /** Documents that moved with the agents, from `moveAgentDocumentsForScopeTransfer`. */
    movedDocumentIds: string[];
    targetUserId: string;
    targetVisibility?: 'private' | 'public';
    targetWorkspaceId: string | null;
  },
): Promise<void> => {
  const { agentIds, movedDocumentIds, targetUserId, targetVisibility, targetWorkspaceId } = params;
  if (agentIds.length === 0) return;

  const spaces = await db
    .update(knowledgeBases)
    .set({
      clientId: null,
      updatedAt: knowledgeBases.updatedAt,
      userId: targetUserId,
      workspaceId: targetWorkspaceId,
      ...(targetWorkspaceId && targetVisibility ? { visibility: targetVisibility } : {}),
    })
    .where(agentSpacesOf(agentIds))
    .returning({ id: knowledgeBases.id });
  if (spaces.length === 0) return;

  await db
    .update(documents)
    // Leaving a space is not an edit of the document.
    .set({ knowledgeBaseId: null, updatedAt: documents.updatedAt as unknown as Date })
    .where(
      and(
        inArray(
          documents.knowledgeBaseId,
          spaces.map(({ id }) => id),
        ),
        movedDocumentIds.length > 0 ? notInArray(documents.id, movedDocumentIds) : undefined,
      ),
    );
};

/**
 * Purge: a space has no life without its agent. Deleting it returns its
 * documents to `knowledge_base_id IS NULL` (FK `set null`), the same state as
 * before migration, instead of leaving them in a library nothing lists.
 */
export const deleteAgentSpaces = async (db: Db, agentIds: string[]): Promise<void> => {
  if (agentIds.length === 0) return;
  await db.delete(knowledgeBases).where(agentSpacesOf(agentIds));
};
