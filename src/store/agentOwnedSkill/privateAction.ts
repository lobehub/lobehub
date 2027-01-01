import { REALTIME_USER_TOPICS } from '@lobechat/const';

import { createReplicaSlice, recordLens } from '@/libs/replica';
import {
  type AgentOwnedSkillDetail,
  type AgentOwnedSkillListItem,
  agentSkillService,
} from '@/services/skill';
import type { StoreSetter } from '@/store/types';

import { type AgentOwnedSkillState } from './initialState';
import { agentOwnedSkillDetailResource, agentOwnedSkillListResource } from './projection';

type Setter = StoreSetter<AgentOwnedSkillState>;

export class AgentOwnedSkillPrivateAction {
  readonly detail;
  readonly list;

  constructor(set: Setter, get: () => AgentOwnedSkillState) {
    this.list = createReplicaSlice(agentOwnedSkillListResource, {
      actionPrefix: 'agentOwnedSkillList',
      fetcher: (agentId) => agentSkillService.listAgentOwned(agentId),
      get,
      // Every write goes through `SkillRegistryService`, which announces it.
      live: {
        fallbackMs: 0,
        topics: [{ kind: 'user', topic: REALTIME_USER_TOPICS.agentSkills }],
        trustOnMount: true,
      },
      set,
      stateKey: 'agentOwnedSkillListReplica',
      view: recordLens<AgentOwnedSkillState, AgentOwnedSkillListItem[]>('agentOwnedSkillListMap'),
    });
    this.detail = createReplicaSlice(agentOwnedSkillDetailResource, {
      actionPrefix: 'agentOwnedSkillDetail',
      fetcher: ({ agentId, skillId }) => agentSkillService.getAgentOwned({ agentId, id: skillId }),
      get,
      set,
      stateKey: 'agentOwnedSkillDetailReplica',
      view: recordLens<AgentOwnedSkillState, AgentOwnedSkillDetail>('agentOwnedSkillDetailMap'),
    });
  }
}
