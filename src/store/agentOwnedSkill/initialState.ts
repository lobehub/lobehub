import { createReplicaState, type ReplicaState } from '@/libs/replica';
import type { AgentOwnedSkillDetail, AgentOwnedSkillListItem } from '@/services/skill';

export interface AgentOwnedSkillState {
  /** Detail per agent + skill (`agentOwnedSkillDetailMap[agentOwnedSkillKey(params)]`). */
  agentOwnedSkillDetailMap: Record<string, AgentOwnedSkillDetail>;
  /** Replica bookkeeping for `agentOwnedSkillDetailMap`. */
  agentOwnedSkillDetailReplica: ReplicaState<AgentOwnedSkillDetail>;
  /** An agent's own skills (`agentOwnedSkillListMap[agentId]`). */
  agentOwnedSkillListMap: Record<string, AgentOwnedSkillListItem[]>;
  /** Replica bookkeeping for `agentOwnedSkillListMap`. */
  agentOwnedSkillListReplica: ReplicaState<AgentOwnedSkillListItem[]>;
  /** Skill ids with a promote-to-library write in flight. */
  promotingSkillIds: string[];
}

export const initialState: AgentOwnedSkillState = {
  agentOwnedSkillDetailMap: {},
  agentOwnedSkillDetailReplica: createReplicaState(),
  agentOwnedSkillListMap: {},
  agentOwnedSkillListReplica: createReplicaState(),
  promotingSkillIds: [],
};
