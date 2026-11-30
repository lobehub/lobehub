import { usesHeterogeneousAgentSystemRole } from '@lobechat/heterogeneous-agents';
import { lobeHubSystemPrompt } from '@lobechat/heterogeneous-agents/protocol';

/**
 * What a dispatched run appends to an external agent's own system prompt
 * (`systemPrompt` on the `lh hetero exec` input): LobeHub's rules, then the
 * agent's core instruction, so the author's own words come last. Undefined for
 * an agent that runs on its own system prompt alone.
 *
 * Every dispatched run has a server operation, which the rules' `lh work`
 * needs, so they always apply here.
 */
export const buildHeteroSystemPrompt = (
  agentType: string,
  systemRole: string | null | undefined,
): string | undefined => {
  if (!usesHeterogeneousAgentSystemRole(agentType)) return;
  return [lobeHubSystemPrompt, systemRole?.trim()].filter(Boolean).join('\n\n');
};
