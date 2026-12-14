import { buildExpertiseContextSnapshot } from '@lobechat/context-engine';
import type { LobeChatDatabase } from '@lobechat/database';
import { RequestTrigger } from '@lobechat/types';

import { ExpertiseModel } from '@/database/models/expertise';
import { UserModel } from '@/database/models/user';

import type { AgentShareGate } from '../../shareGate';

export interface HeteroExpertiseContextDeps {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * The agent's learned expertise (Labs → Self-evolving) for an external agent's
 * turn: the same `<expertise>` block an in-app run receives from
 * `ExpertiseContextInjector`, rendered by the same snapshot builder.
 *
 * An in-app run decides this in `resolveRunSettings` and `operationPrep`, both
 * of which a hetero run never reaches (it is dispatched before them), so the
 * same gates are repeated here:
 * - the run user turned Self-evolving on in Labs;
 * - not an eval attempt, which sees only what its case declares;
 * - a share visitor reads the creator's learned expertise only when the share
 *   allows reading memory.
 *
 * Best-effort: a failed read leaves the turn without the block rather than
 * failing the dispatch.
 */
export const buildHeteroExpertiseContext = async (
  deps: HeteroExpertiseContextDeps,
  params: {
    agentId: string;
    shareGate?: Pick<AgentShareGate, 'shareConfig'>;
    trigger?: string;
  },
): Promise<string | undefined> => {
  const { agentId, shareGate, trigger } = params;
  if (trigger === RequestTrigger.Eval) return;
  if (shareGate && !shareGate.shareConfig.allowReadMemory) return;

  try {
    const preference = await new UserModel(deps.db, deps.userId).getUserPreference();
    if (preference?.lab?.enableSelfLearning !== true) return;

    const snapshot = await buildExpertiseContextSnapshot(
      new ExpertiseModel(deps.db, deps.userId, deps.workspaceId),
      agentId,
    );
    return snapshot?.renderedContext || undefined;
  } catch (error) {
    console.error('Failed to build expertise context for hetero agent:', agentId, error);
    return;
  }
};
