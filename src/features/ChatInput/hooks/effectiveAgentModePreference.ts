import { getAgentStoreState, useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

/** Resolve the effective Agent mode for generation (legacy chat/member overrides normalize to Agent mode). */
export const getEffectiveAgentModePreference = (agentId: string) =>
  agentByIdSelectors.getAgentEnableModeById(agentId)(getAgentStoreState());

/** Reactive counterpart used by capability-gated chat input controls. */
export const useEffectiveAgentModePreference = (agentId: string) => {
  const enableAgentMode = useAgentStore(agentByIdSelectors.getAgentEnableModeById(agentId));

  return {
    enableAgentMode,
    isPreferenceLoading: false,
    usesWorkspaceMemberMode: false,
  };
};
