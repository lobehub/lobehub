import { defineReplica } from '@/libs/replica';
import type { AgentOwnedSkillDetail, AgentOwnedSkillListItem } from '@/services/skill';

/** Agents whose own-skill list survives a reload, most recently used first. */
const MAX_PERSISTED_AGENT_OWNED_SKILL_LISTS = 30;

/** Skills whose content survives a reload, most recently opened first. */
const MAX_PERSISTED_AGENT_OWNED_SKILL_DETAILS = 20;

/**
 * The skills one agent owns (registry rows with `owner_agent_id` set), keyed by
 * `agentId`. Rows carry metadata only, so the persisted copy paints the working
 * sidebar's skills tab on a cold start and the network only confirms it.
 */
export const agentOwnedSkillListResource = defineReplica<string, AgentOwnedSkillListItem[]>({
  key: (agentId) => agentId,
  name: 'agentOwnedSkillList',
  persist: { maxEntries: MAX_PERSISTED_AGENT_OWNED_SKILL_LISTS },
  storage: 'indexedDB',
  version: 1,
});

/**
 * SWR key of every agent-owned skill the user can see, across agents: the list
 * the skill page's sidebar reads. Revalidate it when a skill leaves an agent.
 */
export const ALL_AGENT_OWNED_SKILLS_SWR_KEY = 'agent-owned-skills-all';

export interface AgentOwnedSkillParams {
  agentId: string;
  skillId: string;
}

export const agentOwnedSkillKey = ({ agentId, skillId }: AgentOwnedSkillParams) =>
  `${agentId}/${skillId}`;

/**
 * One agent-owned skill with every file's text and its version history, read by
 * the skill's page and the detail modal. The persisted copy paints a skill that
 * was opened before on the page's first frame while the network confirms it; it
 * carries file contents, so the cap keeps only the most recently opened ones.
 */
export const agentOwnedSkillDetailResource = defineReplica<
  AgentOwnedSkillParams,
  AgentOwnedSkillDetail
>({
  key: agentOwnedSkillKey,
  name: 'agentOwnedSkillDetail',
  persist: { maxEntries: MAX_PERSISTED_AGENT_OWNED_SKILL_DETAILS },
  storage: 'indexedDB',
  version: 1,
});
