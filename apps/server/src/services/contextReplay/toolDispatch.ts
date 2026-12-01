import { builtinTools } from '@lobechat/builtin-tools';
import { assertToolDispatchPolicy } from '@lobechat/mecha';
import type { ContextReplayExecutionBinding } from '@lobechat/types';
import { resolveAgentAgencyConfig } from '@lobechat/types';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { assertCanUseConversationTargets } from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import {
  loadWorkspaceMemberOverrides,
  resolveCanManage,
} from '@/server/services/aiAgent/pipeline/resolveRunAgentConfig';

interface ToolPolicyContext {
  agentId: string;
  db: LobeChatDatabase;
  includeShareVisitor?: boolean;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const loadPolicy = async (input: ToolPolicyContext) => {
  await assertCanUseConversationTargets(input, [{ agentId: input.agentId }]);
  const [policy, topic] = await Promise.all([
    new AgentModel(input.db, input.userId, input.workspaceId).getAgentToolPolicy(input.agentId),
    input.topicId
      ? new TopicModel(input.db, input.userId, input.workspaceId, undefined, {
          includeShareVisitor: input.includeShareVisitor,
        }).findById(input.topicId)
      : undefined,
  ]);
  if (!policy || (input.topicId && !topic)) throw new Error('Conversation is no longer available');
  const workspaceId = policy.workspaceId ?? input.workspaceId;
  const [overrides, canManage] = await Promise.all([
    loadWorkspaceMemberOverrides(input, input.agentId),
    resolveCanManage(input, policy, workspaceId, !!workspaceId && policy.visibility !== 'private'),
  ]);
  const agencyConfig = resolveAgentAgencyConfig(policy.agencyConfig, overrides.device, {
    canManage,
    visibility: policy.visibility,
    workspaceId,
  });
  return { policy: { ...policy, agencyConfig }, topic };
};
const bindingOf = ({ policy, topic }: Awaited<ReturnType<typeof loadPolicy>>) => ({
  topicDeviceId: topic?.metadata?.boundDeviceId ?? null,
  agentDeviceId: policy.agencyConfig?.boundDeviceId ?? null,
});
export const getCurrentExecutionBinding = async (input: ToolPolicyContext) =>
  bindingOf(await loadPolicy(input));

export const assertCurrentToolDispatch = async (
  input: ToolPolicyContext & {
    apiName: string;
    expectedBinding?: ContextReplayExecutionBinding;
    expectedDeviceId?: string;
    grantedToolIds?: string[];
    identifier: string;
  },
) => {
  const loaded = await loadPolicy(input);
  const { policy, topic } = loaded;
  assertToolDispatchPolicy({
    ...input,
    chatConfig: policy.chatConfig,
    executionTarget: policy.agencyConfig?.executionTarget,
    plugins: policy.plugins ?? undefined,
    conversationMode: topic?.metadata?.conversationMode,
    currentDeviceId: topic?.metadata?.boundDeviceId ?? policy.agencyConfig?.boundDeviceId,
    currentBinding: bindingOf(loaded),
    manifest: builtinTools.find((tool) => tool.identifier === input.identifier)?.manifest,
  });
};
