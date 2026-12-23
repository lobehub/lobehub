import debug from 'debug';

import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

const log = debug('lobe-server:agent-space');

/** Bounds the work one access can trigger; the next access continues. */
const MAX_BATCHES_PER_ACCESS = 5;

interface AgentSpaceMigrationParams {
  agentId: string;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface AgentSpaceMigrationTotals {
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
  userId,
  workspaceId,
}: AgentSpaceMigrationParams): Promise<AgentSpaceMigrationTotals> => {
  const repository = new AgentSpaceRepository(db, userId, workspaceId);
  const totals: AgentSpaceMigrationTotals = { ejected: 0, migrated: 0 };

  for (let batch = 0; batch < MAX_BATCHES_PER_ACCESS; batch += 1) {
    const { done, ejected, migrated, skipped } = await repository.migrateBatch(agentId);
    totals.ejected += ejected;
    totals.migrated += migrated;
    if (done || skipped) break;
  }

  if (totals.ejected > 0 || totals.migrated > 0) {
    log('agent %s: migrated %d, ejected %d', agentId, totals.migrated, totals.ejected);
  }

  return totals;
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
