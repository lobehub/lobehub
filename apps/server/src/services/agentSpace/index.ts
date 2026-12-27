import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

const log = debug('lobe-server:agent-space');

/** Bounds the work one access can trigger; the next access continues. */
const MAX_BATCHES_PER_ACCESS = 5;

/** Someone is waiting for the whole library here, so it goes much further in one go. */
const MAX_BATCHES_PER_OPEN = 50;

interface AgentSpaceMigrationParams {
  agentId: string;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface AgentSpaceMigrationTotals {
  /** Documents people put in the space that the agent can now read. */
  adopted: number;
  /** Managed skill files taken back out of the space. */
  ejected: number;
  /** Ordinary documents moved into the space. */
  migrated: number;
}

/**
 * Brings part of an agent's documents into line with its dedicated knowledge base.
 *
 * Runs whatever `agent_knowledge_space` says: the migration only fills
 * `documents.knowledge_base_id`, and `agent_documents` stays the read path, so an
 * agent reads the same documents before, during and after it. The flag only
 * decides whether the spaces are shown.
 */
export const migrateAgentSpace = async ({
  agentId,
  db,
  maxBatches = MAX_BATCHES_PER_ACCESS,
  userId,
  workspaceId,
}: AgentSpaceMigrationParams & { maxBatches?: number }): Promise<AgentSpaceMigrationTotals> => {
  const repository = new AgentSpaceRepository(db, userId, workspaceId);
  const totals: AgentSpaceMigrationTotals = { adopted: 0, ejected: 0, migrated: 0 };

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const { adopted, done, ejected, migrated, skipped } = await repository.migrateBatch(agentId);
    totals.adopted += adopted;
    totals.ejected += ejected;
    totals.migrated += migrated;
    if (done || skipped) break;
  }

  if (totals.adopted > 0 || totals.ejected > 0 || totals.migrated > 0) {
    log('agent %s: %O', agentId, totals);
  }

  return totals;
};

/**
 * Makes an agent's library ready to browse: creates it on first use and moves in the
 * documents still waiting outside, so it does not open half empty.
 *
 * Returns:
 * - The knowledge base id, or undefined when the agent is not visible to the caller.
 */
export const openAgentSpace = async (
  params: AgentSpaceMigrationParams,
): Promise<string | undefined> => {
  const { agentId, db, userId, workspaceId } = params;
  // Resolves access to the agent, which the migration leaves to its caller.
  const spaceId = await new AgentSpaceRepository(db, userId, workspaceId).ensure(agentId);
  if (!spaceId) return undefined;

  await migrateAgentSpace({ ...params, maxBatches: MAX_BATCHES_PER_OPEN });

  return spaceId;
};

/** Client-facing reason a document cannot leave the library of the agent it belongs to. */
export const AGENT_SPACE_DOCUMENT_CANNOT_LEAVE = 'AGENT_SPACE_DOCUMENT_CANNOT_LEAVE';

type LibraryContext = Pick<AgentSpaceMigrationParams, 'db' | 'userId' | 'workspaceId'>;

const cannotLeave = () =>
  new TRPCError({ code: 'FORBIDDEN', message: AGENT_SPACE_DOCUMENT_CANNOT_LEAVE });

/**
 * Files items into a library, keeping agents' libraries consistent with what their
 * agents read: items added to one become readable by its agent, and a document that
 * already belongs to an agent is refused, since the agent would go on reading it from a
 * library that is no longer its own. Copy it instead.
 */
export const fileIntoLibrary = async <T>(
  { db, userId, workspaceId }: LibraryContext,
  { ids, knowledgeBaseId }: { ids: string[]; knowledgeBaseId: string },
  addFiles: () => Promise<T>,
): Promise<T> => {
  const repository = new AgentSpaceRepository(db, userId, workspaceId);
  const documentIds = ids.filter((id) => id.startsWith('docs_'));
  if ((await repository.listFiledDocumentIds(documentIds, knowledgeBaseId)).length > 0)
    throw cannotLeave();

  const result = await addFiles();
  await repository.adopt(knowledgeBaseId, documentIds);
  return result;
};

/** Refuses to take documents out of an agent's library; see {@link fileIntoLibrary}. */
export const assertDocumentsMayLeaveLibrary = async (
  { db, userId, workspaceId }: LibraryContext,
  { ids, knowledgeBaseId }: { ids: string[]; knowledgeBaseId: string },
) => {
  if (!ids.some((id) => id.startsWith('docs_'))) return;
  if (await new AgentSpaceRepository(db, userId, workspaceId).findAgentId(knowledgeBaseId))
    throw cannotLeave();
};

/**
 * Runs {@link migrateAgentSpace} in the background, so neither listing documents
 * nor starting a run waits on it or fails because of it.
 *
 * Unscoped: it is not part of a step's settlement, and must never stall the
 * step loop's flush when it is scheduled from inside a run.
 */
export const scheduleAgentSpaceMigration = (params: AgentSpaceMigrationParams) => {
  afterUnscoped(async () => {
    try {
      await migrateAgentSpace(params);
    } catch (error) {
      console.error('[AgentSpace] Failed to migrate agent documents:', error);
    }
  });
};
