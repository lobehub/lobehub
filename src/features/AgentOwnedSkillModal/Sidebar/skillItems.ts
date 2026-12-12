import { agentDisplayName } from '@lobechat/types';

import type { AgentOwnedSkillWithAgent } from '@/services/skill';

/** One sidebar row: a skill and the agent that owns it. */
export interface AgentSkillItem {
  agentAvatar: string | null;
  agentBackgroundColor: string | null;
  agentId: string;
  agentName: string;
  id: string;
  name: string;
}

/** One entry of the agent filter: an agent that owns at least one skill. */
export interface AgentSkillOwner {
  agentAvatar: string | null;
  agentBackgroundColor: string | null;
  agentId: string;
  agentName: string;
  count: number;
}

export interface AgentSkillFilter {
  /** Only this agent's skills; `undefined` keeps every agent. */
  agentId?: string;
  keyword: string;
}

/** Flattens the cross-agent list into rows, keeping the server order (by agent, then by name). */
export const toSkillItems = (
  rows: AgentOwnedSkillWithAgent[],
  untitledAgent: string,
): AgentSkillItem[] =>
  rows.map((row) => ({
    agentAvatar: row.agentAvatar,
    agentBackgroundColor: row.agentBackgroundColor,
    agentId: row.agentId,
    agentName: agentDisplayName({ name: row.agentName, title: row.agentTitle }, untitledAgent),
    id: row.id,
    name: row.name,
  }));

/** The agents the filter offers, in the order they first appear, each with its skill count. */
export const listSkillOwners = (items: AgentSkillItem[]): AgentSkillOwner[] => {
  const owners = new Map<string, AgentSkillOwner>();

  for (const item of items) {
    const owner = owners.get(item.agentId);
    if (owner) {
      owner.count += 1;
      continue;
    }
    owners.set(item.agentId, {
      agentAvatar: item.agentAvatar,
      agentBackgroundColor: item.agentBackgroundColor,
      agentId: item.agentId,
      agentName: item.agentName,
      count: 1,
    });
  }

  return [...owners.values()];
};

/**
 * Narrows the rows to one agent and to a keyword, matched case-insensitively
 * against the skill name and its agent's name.
 */
export const filterSkillItems = (
  items: AgentSkillItem[],
  { agentId, keyword }: AgentSkillFilter,
): AgentSkillItem[] => {
  const needle = keyword.trim().toLowerCase();

  return items.filter((item) => {
    if (agentId && item.agentId !== agentId) return false;
    if (!needle) return true;
    return (
      item.name.toLowerCase().includes(needle) || item.agentName.toLowerCase().includes(needle)
    );
  });
};
