import { AgentSkillsIdentifier } from '@lobechat/builtin-tool-agent-skills';
import {
  AgentSkillsExecutionRuntime,
  type AgentSkillsRuntimeService,
} from '@lobechat/builtin-tool-agent-skills/executionRuntime';

import { SkillRegistryService } from '@/server/services/skillRegistry';
import { createAgentSkillsToolService } from '@/server/services/skillRegistry/agentSkillsTool';

import { resolveTaskWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';

/**
 * Server runtime for `lobe-agent-skills`: the conversation's agent authors its
 * own skills in the skill registry.
 *
 * Expects:
 * - `userId` and `serverDB` in the tool execution context; the target agent is
 *   always the run's `agentId`, never a model argument.
 * - No share visitor: authoring writes under the creator's account, so the
 *   tool is kept out of the share allowlist and refused here as well.
 */
export const agentSkillsRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Agent Skills execution');
    }
    if (context.agentShareVisitor) {
      throw new Error('Agent Skills is not available to Agent Share visitors');
    }

    const db = context.serverDB;
    const userId = context.userId;
    const { taskId } = context;
    // Same fail-closed scope recovery as Agent Documents: a task anchor that is
    // gone or belongs to another workspace refuses the call.
    let servicePromise: Promise<AgentSkillsRuntimeService> | undefined;
    const getService = () =>
      (servicePromise ??= resolveTaskWorkspaceId(db, taskId, context.workspaceId).then(
        (workspaceId) =>
          createAgentSkillsToolService(new SkillRegistryService(db, userId, workspaceId)),
      ));

    return new AgentSkillsExecutionRuntime({
      createSkill: async (params) => (await getService()).createSkill(params),
      getSkill: async (params) => (await getService()).getSkill(params),
      listSkills: async (params) => (await getService()).listSkills(params),
      updateSkill: async (params) => (await getService()).updateSkill(params),
    });
  },
  identifier: AgentSkillsIdentifier,
};
