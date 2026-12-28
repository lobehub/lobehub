import { getAgentRuntimeConfig } from '@lobechat/builtin-agents';
import { builtinTools } from '@lobechat/builtin-tools';
import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { assertToolDispatchPolicy } from '@lobechat/mecha';
import type { ContextReplayExecutionBinding } from '@lobechat/types';
import {
  EVERY_API_RESOLVE_CONTEXT,
  getOptedInPluginIds,
  normalizeBuiltinToolIdentifier,
  resolveAgentAgencyConfig,
} from '@lobechat/types';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { TopicItem } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { assertCanUseConversationTargets } from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import {
  loadWorkspaceMemberOverrides,
  resolveCanManage,
} from '@/server/services/aiAgent/pipeline/resolveRunAgentConfig';

interface ToolPolicyContext {
  agentId: string;
  db: LobeChatDatabase;
  /**
   * Set by a server run checking its own topic, which was authorized when the run started. A run
   * that answers someone else as the agent's owner works on a topic tagged with the asker, which
   * the owner's own reads leave out. A client's check never sets it.
   */
  includeShareVisitor?: boolean;
  isolatedVisitorUserId?: string;
  /**
   * Shared topic read already made in this request with the same user,
   * workspace and share-visitor scope as this policy check.
   */
  topic?: () => Promise<TopicItem | undefined>;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const loadPolicy = async (input: ToolPolicyContext) => {
  await assertCanUseConversationTargets(input, [{ agentId: input.agentId }]);
  const [policy, topic] = await Promise.all([
    new AgentModel(input.db, input.userId, input.workspaceId).getAgentToolPolicy(input.agentId),
    input.topicId
      ? input.topic
        ? input.topic()
        : new TopicModel(input.db, input.userId, input.workspaceId, undefined, {
            includeShareVisitor: input.includeShareVisitor || !!input.isolatedVisitorUserId,
          }).findById(input.topicId)
      : undefined,
  ]);
  if (!policy || (input.topicId && !topic)) throw new Error('Conversation is no longer available');
  if (
    input.isolatedVisitorUserId &&
    (topic?.senderId !== input.isolatedVisitorUserId ||
      topic.agentId !== input.agentId ||
      policy.userId !== input.userId ||
      policy.workspaceId ||
      input.workspaceId)
  )
    throw new Error('Conversation is no longer available');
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
const bindingOf = ({
  policy,
  topic,
}: Awaited<ReturnType<typeof loadPolicy>>): ContextReplayExecutionBinding => ({
  topicDeviceId: topic?.metadata?.boundDeviceId ?? null,
  agentDeviceId: policy.agencyConfig?.boundDeviceId ?? null,
  executionTarget: policy.agencyConfig?.executionTarget ?? null,
});
export const getCurrentExecutionBinding = async (input: ToolPolicyContext) =>
  bindingOf(await loadPolicy(input));

/**
 * A builtin agent (the verifier, …) declares its tools in code: its runtime
 * config adds them to the run, while its stored row may list none. Count them
 * as the agent's own plugins, the same as the run did.
 */
const withBuiltinRuntimePlugins = (policy: { plugins?: unknown; slug?: string | null }) => {
  const stored = (policy.plugins ?? []) as NonNullable<Parameters<typeof getOptedInPluginIds>[0]>;
  if (!policy.slug) return stored;
  const declared =
    getAgentRuntimeConfig(policy.slug, { plugins: getOptedInPluginIds(stored) })?.plugins ?? [];
  return [...stored, ...declared];
};

/**
 * The APIs a builtin tool still has. The documents tool carries more of them in a run where it also
 * covers the knowledge bases, so its static manifest alone would refuse those calls. Which of the
 * two the run got was decided when it was assembled; this only asks whether the API exists.
 */
const findCurrentManifest = (identifier: string): LobeToolManifest | undefined => {
  const tool = builtinTools.find(
    (item) => item.identifier === normalizeBuiltinToolIdentifier(identifier),
  );
  const merged = tool?.resolveManifest?.(EVERY_API_RESOLVE_CONTEXT);
  if (!tool || !merged) return tool?.manifest as LobeToolManifest | undefined;
  return { ...tool.manifest, api: [...tool.manifest.api, ...merged.api] } as LobeToolManifest;
};

export const assertCurrentToolDispatch = async (
  input: ToolPolicyContext & {
    apiName: string;
    credentialKeys?: string[];
    expectedBinding?: ContextReplayExecutionBinding;
    expectedDeviceId?: string;
    grantedToolIds?: string[];
    identifier: string;
  },
) => {
  // A stale or malformed call must not inherit the owner's broader tool policy.
  if (
    input.isolatedVisitorUserId &&
    (input.identifier !== ChannelIdentifier || input.apiName !== ChannelApiName.postMessage)
  )
    throw new Error('This tool is unavailable to this visitor');
  const loaded = await loadPolicy(input);
  const { policy, topic } = loaded;
  assertToolDispatchPolicy({
    ...input,
    chatConfig: policy.chatConfig,
    executionTarget: policy.agencyConfig?.executionTarget,
    plugins: withBuiltinRuntimePlugins(policy),
    conversationMode: topic?.metadata?.conversationMode,
    // Device and environment changes are judged against the binding this run
    // started under (`expectedBinding`), never against the run's routed device.
    currentBinding: bindingOf(loaded),
    manifest: findCurrentManifest(input.identifier),
  });
};

/**
 * The dispatch check of {@link assertCurrentToolDispatch} as a predicate over many tools, with
 * the agent's policy read once: what a caller lists for a conversation must be what it may run.
 */
export const createToolDispatchFilter = async (
  input: ToolPolicyContext & { grantedToolIds?: string[] },
) => {
  const loaded = await loadPolicy(input);
  const { policy, topic } = loaded;
  const plugins = withBuiltinRuntimePlugins(policy);
  const currentBinding = bindingOf(loaded);
  return (tool: { apiName: string; identifier: string; manifest?: LobeToolManifest }) => {
    try {
      assertToolDispatchPolicy({
        ...tool,
        chatConfig: policy.chatConfig,
        conversationMode: topic?.metadata?.conversationMode,
        currentBinding,
        executionTarget: policy.agencyConfig?.executionTarget,
        grantedToolIds: input.grantedToolIds,
        plugins,
      });
      return true;
    } catch {
      return false;
    }
  };
};
