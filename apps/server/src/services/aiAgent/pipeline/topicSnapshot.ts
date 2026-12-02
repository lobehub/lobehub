import { isHeterogeneousAgentModelId } from '@lobechat/const';
import type { ChatTopicMetadata, HeterogeneousProviderConfig } from '@lobechat/types';
import {
  resolveHeterogeneousProviderTopicModel,
  resolveHeterogeneousTopicRuntimeSnapshot,
} from '@lobechat/types';
import debug from 'debug';

import { AiModelModel } from '@/database/models/aiModel';
import { resolveModelExtendParamsForUser } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextHints';
import type { AgentConfigWithId } from '@/server/services/agent';

import type { TurnSetupDeps } from './turnSetup';

const log = debug('lobe-server:ai-agent-service');

/**
 * Build the reasoning snapshot for a topic being created — see
 * `ChatTopicMetadata.reasoningConfig` / `heteroEffort` / `heteroSpeed`. Returns
 * undefined when there is nothing to pin (non-reasoning model, hetero agent
 * without effort or speed), leaving metadata untouched. Never throws: a failed
 * lookup means the topic follows the user-level config until the user pins one.
 */
const resolveTopicReasoningSnapshot = async ({
  deps,
  heterogeneousProvider,
  isHeteroTopic,
  model,
  provider,
}: {
  deps: Pick<TurnSetupDeps, 'db' | 'userId' | 'workspaceId'>;
  heterogeneousProvider: HeterogeneousProviderConfig | undefined;
  isHeteroTopic: boolean;
  model: string;
  provider: string;
}): Promise<
  Pick<ChatTopicMetadata, 'heteroEffort' | 'heteroSpeed' | 'reasoningConfig'> | undefined
> => {
  if (isHeteroTopic) {
    const snapshot = resolveHeterogeneousTopicRuntimeSnapshot(heterogeneousProvider);
    return Object.keys(snapshot).length === 0 ? undefined : snapshot;
  }

  try {
    const aiModelModel = new AiModelModel(deps.db, deps.userId, deps.workspaceId);
    const { modelHasReasoningControls } = await resolveModelExtendParamsForUser({
      aiModelModel,
      model,
      provider,
    });
    if (!modelHasReasoningControls) return undefined;

    const reasoningConfig = await aiModelModel.getModelReasoningConfig(model, provider);
    return { reasoningConfig: reasoningConfig ?? {} };
  } catch (error) {
    log('execAgent: failed to snapshot topic reasoning config for %s: %O', model, error);
    return undefined;
  }
};

/** Snapshot only newly created topics, including callers that pre-create before setupTurn. */
export const resolveNewTopicSnapshot = async (
  deps: Pick<TurnSetupDeps, 'db' | 'userId' | 'workspaceId'>,
  agentConfig: AgentConfigWithId,
  overrides?: { model?: string; provider?: string },
) => {
  const model = overrides?.model ?? agentConfig.model!;
  const provider = overrides?.provider ?? agentConfig.provider!;
  const heterogeneousProvider = agentConfig.agencyConfig?.heterogeneousProvider;
  const heteroType =
    heterogeneousProvider?.type ?? (isHeterogeneousAgentModelId(model) ? model : undefined);
  const heteroModel = heterogeneousProvider
    ? resolveHeterogeneousProviderTopicModel(heterogeneousProvider)
    : undefined;
  return {
    metadata: await resolveTopicReasoningSnapshot({
      deps,
      heterogeneousProvider,
      isHeteroTopic: !!heteroType,
      model,
      provider,
    }),
    model: heteroModel?.model ?? (heteroType ? undefined : model),
    provider: heteroModel?.provider ?? heteroType ?? provider,
  };
};
