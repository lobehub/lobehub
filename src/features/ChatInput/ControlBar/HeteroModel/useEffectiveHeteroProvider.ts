import {
  applyTopicModelToHeterogeneousProvider,
  getHeteroSelectorCapability,
} from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { useHeteroMemberPinStore } from '@/store/chat/heteroMemberPin';
import { topicSelectors } from '@/store/chat/slices/topic/selectors';
import { resolveCallerHeterogeneousProvider } from '@/store/chat/utils/callerHeterogeneousProvider';
import { useUserStore } from '@/store/user';
import { workspaceUserSettingsSelectors } from '@/store/user/selectors';

import { useAgentId } from '../../hooks/useAgentId';
import { useTopicId } from '../../hooks/useTopicId';

/**
 * The composer's heterogeneous provider with this topic's model, effort and speed pins
 * applied. Pins follow this composer's topic (see `useTopicId`), never the global active
 * topic. Without a topic the caller's own config applies: the shared Agent config, plus a
 * Workspace member's own model and the effort / speed they picked (see `heteroMemberPin`).
 *
 * `provider` stays the shared Agent config: it is what a manager's pick patches.
 */
export const useEffectiveHeteroProvider = () => {
  const agentId = useAgentId();
  const [agent, agencyConfig] = useAgentStore(
    (s) => [
      agentByIdSelectors.getAgentById(agentId)(s),
      agentByIdSelectors.getAgencyConfigById(agentId)(s),
    ],
    isEqual,
  );
  const provider = agencyConfig?.heterogeneousProvider;
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const memberOverride = useUserStore(
    workspaceUserSettingsSelectors.agentModelOverrideById(agentId),
    isEqual,
  );
  const callerProvider = resolveCallerHeterogeneousProvider({
    agencyConfig,
    agent,
    canManage: canManageAgent,
    memberOverride,
  });
  const topicId = useTopicId();
  const storedTopicPin = useChatStore(
    (s) => (topicId ? topicSelectors.getTopicHeteroPinById(topicId)(s) : undefined),
    isEqual,
  );
  const memberPin = useHeteroMemberPinStore((s) => s.pins[agentId]);
  const topicPin = topicId ? storedTopicPin : memberPin;
  const effectiveProvider = callerProvider
    ? applyTopicModelToHeterogeneousProvider(callerProvider, topicPin)
    : undefined;

  return { agentId, effectiveProvider, provider, topicId, topicPin };
};

/** The model this composer's next run uses, as the CLI names it (e.g. `opus`, `fable`). */
export const useSelectedHeteroModel = (): string | undefined => {
  const { effectiveProvider } = useEffectiveHeteroProvider();
  return getHeteroSelectorCapability(effectiveProvider?.type)?.model?.resolve(effectiveProvider);
};
