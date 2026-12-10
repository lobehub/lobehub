import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { createDevtools } from '../middleware/createDevtools';
import { expose } from '../middleware/expose';
import { type AgentOwnedSkillState, initialState } from './initialState';

const devtools = createDevtools('agentOwnedSkill');

export const useAgentOwnedSkillStore = createWithEqualityFn<AgentOwnedSkillState>()(
  devtools(() => initialState),
  shallow,
);

expose('agentOwnedSkill', useAgentOwnedSkillStore);
