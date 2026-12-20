import { agentDisplayName } from '@lobechat/types';

import type { AgentOwnedSkillWithAgent } from '@/services/skill';

/** One sidebar row: a skill and the agent that owns it. */
export interface AgentSkillItem {
  agentAvatar: string | null;
  agentBackgroundColor: string | null;
  agentId: string;
  agentName: string;
  /** The member who created the owning agent. */
  agentUserId: string;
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
    agentUserId: row.agentUserId,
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

/** A titled section of the sidebar: one agent's skills, or the skills of one member's agents. */
export type AgentSkillGroup =
  | { agent: AgentSkillOwner; key: string; kind: 'agent'; skills: AgentSkillItem[] }
  | { key: string; kind: 'user'; skills: AgentSkillItem[]; userId?: string };

/**
 * Sections the rows under their agent, in the server order (by agent name);
 * the rows keep their order inside each section.
 */
export const groupSkillItemsByAgent = (items: AgentSkillItem[]): AgentSkillGroup[] => {
  const owners = new Map(listSkillOwners(items).map((owner) => [owner.agentId, owner]));
  const groups = new Map<string, AgentSkillItem[]>();
  for (const item of items) {
    const group = groups.get(item.agentId);
    if (group) group.push(item);
    else groups.set(item.agentId, [item]);
  }

  return [...groups.entries()].map(([agentId, skills]) => ({
    agent: owners.get(agentId)!,
    key: `agent:${agentId}`,
    kind: 'agent' as const,
    skills,
  }));
};

/**
 * Sections the rows under the member who created their agent, sections sorted
 * by that member's name. Members `nameOf` cannot resolve share one last
 * section instead of one each; rows keep their order (by agent, then name).
 */
export const groupSkillItemsByUser = (
  items: AgentSkillItem[],
  nameOf: (userId: string) => string | undefined,
): AgentSkillGroup[] => {
  const buckets = new Map<string, AgentSkillItem[]>();
  for (const item of items) {
    const key = nameOf(item.agentUserId) ? item.agentUserId : '';
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => {
      if (!a || !b) return a ? -1 : b ? 1 : 0;
      return nameOf(a)!.localeCompare(nameOf(b)!);
    })
    .map(([userId, skills]) => ({
      key: `user:${userId || 'unknown'}`,
      kind: 'user' as const,
      skills,
      userId: userId || undefined,
    }));
};
