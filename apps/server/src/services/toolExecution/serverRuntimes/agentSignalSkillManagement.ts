import {
  AGENT_SIGNAL_SKILL_MANAGEMENT_IDENTIFIER,
  AGENT_SIGNAL_SKILL_MANAGEMENT_TOOL_API_NAMES,
} from '@lobechat/builtin-tool-agent-signal';
import { AgentSignalToolExecutionRuntime } from '@lobechat/builtin-tool-agent-signal/executionRuntime';

import { createResourceRuntimePrimitives } from '@/server/services/agentSignal/services/selfIteration/tools/runtimePrimitives';
import { readTopicTrajectory } from '@/server/services/agentSignal/services/skillCapture/trajectory';
import { SkillManagementService } from '@/server/services/skillManagement';

import type { ServerRuntimeRegistration } from './types';

/**
 * Registers the same-turn skill-management builtin server runtime, so an
 * `execAgent` run with `plugins: ['agent-signal-skill-management']` can execute
 * its tools. The surface is skill-only (safe managed-skill reads + creates /
 * CAS replaces) — no memory, no proposal/idea recorders — plus
 * `readTopicTrajectory`, which pages through the source conversations the prompt
 * names. Those reads are scoped to the run's user and reviewed agent.
 */
export const agentSignalSkillManagementRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    const { agentId, operationId, serverDB, userId, workspaceId } = context;
    if (!agentId || !userId || !serverDB) {
      throw new Error('agent-signal-skill-management requires agentId, userId and serverDB');
    }

    const service = createResourceRuntimePrimitives({
      agentId,
      db: serverDB,
      memoryReason: (count) =>
        `Agent Signal skill-management memory candidate from ${count} evidence refs.`,
      operationId,
      skillDocumentService: new SkillManagementService(serverDB, userId, workspaceId),
      userId,
    });

    const optionalString = (value: unknown) =>
      typeof value === 'string' && value.length > 0 ? value : undefined;
    const optionalNumber = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;

    return new AgentSignalToolExecutionRuntime({
      apiNames: AGENT_SIGNAL_SKILL_MANAGEMENT_TOOL_API_NAMES,
      service: {
        ...service,
        readTopicTrajectory: async (input) => {
          const topicId = optionalString(input.topicId);
          if (!topicId) throw new Error('topicId is required');

          const page = await readTopicTrajectory(
            serverDB,
            { agentId, userId, workspaceId },
            {
              cursor: optionalNumber(input.cursor),
              limit: optionalNumber(input.limit),
              sinceMessageId: optionalString(input.sinceMessageId),
              threadId: optionalString(input.threadId),
              topicId,
              untilMessageId: optionalString(input.untilMessageId),
            },
          );
          if (!page) throw new Error(`Topic ${topicId} is not a conversation of this agent`);

          return page;
        },
      },
    });
  },
  identifier: AGENT_SIGNAL_SKILL_MANAGEMENT_IDENTIFIER,
};
