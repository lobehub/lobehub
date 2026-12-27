import type { AgentState } from '@lobechat/agent-runtime';
import { getModelPropertyWithFallback } from '@lobechat/model-runtime';

/**
 * The run's context window: the one the user set on their own model row (custom
 * models exist only there), then the model card's. Undefined when neither names
 * one, which leaves the default to the token counter.
 */
export const resolveContextWindowTokens = async (
  config: AgentState['modelRuntimeConfig'],
): Promise<number | undefined> => {
  if (!config?.model || !config.provider) return undefined;

  const facts = config.modelFacts;
  if (facts?.model === config.model && facts.provider === config.provider) {
    const userWindow = facts.userModelRow?.contextWindowTokens;
    if (userWindow && userWindow > 0) return userWindow;
  }

  return getModelPropertyWithFallback<number | undefined>(
    config.model,
    'contextWindowTokens',
    config.provider,
  );
};
