import { agentDisplayName, type AgentNameFields } from '@lobechat/types';

/**
 * The head of an agent's detail: its name, then its role on a line of its own.
 *
 * The role is labelled because the reader may write it back: with only a bare
 * title at the top, a model took `title` for the name and renamed an agent by
 * overwriting its role.
 */
export const agentIdentityLines = (agent: AgentNameFields): string[] => {
  const label = agentDisplayName(agent);
  if (!label) return [];

  const title = agent.name?.trim() ? agent.title?.trim() : undefined;

  return [`**${label}**`, ...(title ? [`Title (role): ${title}`] : [])];
};
