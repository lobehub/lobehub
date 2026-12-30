import type { ChatGroupConfig } from '../types/chatGroup';

/**
 * A copied group talks to copies of its members. Point the steps of its flow at
 * them; a member without a copy keeps its id.
 */
export const remapFlowAgents = <T extends ChatGroupConfig | null | undefined>(
  config: T,
  agentIdMap: Map<string, string>,
): T => {
  if (!config?.flow || agentIdMap.size === 0) return config;
  return {
    ...config,
    flow: {
      ...config.flow,
      steps: config.flow.steps.map((step) =>
        step.agentIds
          ? { ...step, agentIds: step.agentIds.map((id) => agentIdMap.get(id) ?? id) }
          : step,
      ),
    },
  };
};
