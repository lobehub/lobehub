import { AgentSkillsExecutionRuntime } from '@lobechat/builtin-tool-agent-skills/executionRuntime';
import { AgentSkillsExecutor } from '@lobechat/builtin-tool-agent-skills/executor';

import { agentSkillRegistryService } from '@/services/agentSkillRegistry';

export const agentSkillsExecutor = new AgentSkillsExecutor(
  new AgentSkillsExecutionRuntime(agentSkillRegistryService),
);
