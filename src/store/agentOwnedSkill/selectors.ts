import type { AgentOwnedSkillDetail, AgentOwnedSkillListItem } from '@/services/skill';

import type { AgentOwnedSkillState } from './initialState';
import { agentOwnedSkillKey, type AgentOwnedSkillParams } from './projection';

/** One agent's own skills, or `undefined` before the first paint. */
const getSkillList =
  (agentId?: string | null) =>
  (s: AgentOwnedSkillState): AgentOwnedSkillListItem[] | undefined =>
    agentId ? s.agentOwnedSkillListMap[agentId] : undefined;

/** One skill's detail, or `undefined` before it loads. */
const getSkillDetail =
  (params?: AgentOwnedSkillParams | null) =>
  (s: AgentOwnedSkillState): AgentOwnedSkillDetail | undefined =>
    params ? s.agentOwnedSkillDetailMap[agentOwnedSkillKey(params)] : undefined;

const isPromoting =
  (skillId: string) =>
  (s: AgentOwnedSkillState): boolean =>
    s.promotingSkillIds.includes(skillId);

export const agentOwnedSkillSelectors = {
  getSkillDetail,
  getSkillList,
  isPromoting,
};
