import { agentDisplayName } from '@lobechat/types';

import type { AgentOwnedSkillWithAgent } from '@/services/skill';

export interface AgentSkillGroup {
  agentAvatar: string | null;
  agentBackgroundColor: string | null;
  agentId: string;
  agentName: string;
  skills: Pick<AgentOwnedSkillWithAgent, 'description' | 'id' | 'name'>[];
}

/**
 * Groups the cross-agent skill list under the agent that owns each skill, in
 * the order the server returns (by agent, then by skill name).
 */
export const groupSkillsByAgent = (
  rows: AgentOwnedSkillWithAgent[],
  untitledAgent: string,
): AgentSkillGroup[] => {
  const groups = new Map<string, AgentSkillGroup>();

  for (const row of rows) {
    let group = groups.get(row.agentId);
    if (!group) {
      group = {
        agentAvatar: row.agentAvatar,
        agentBackgroundColor: row.agentBackgroundColor,
        agentId: row.agentId,
        agentName: agentDisplayName({ name: row.agentName, title: row.agentTitle }, untitledAgent),
        skills: [],
      };
      groups.set(row.agentId, group);
    }
    group.skills.push({ description: row.description, id: row.id, name: row.name });
  }

  return [...groups.values()];
};
