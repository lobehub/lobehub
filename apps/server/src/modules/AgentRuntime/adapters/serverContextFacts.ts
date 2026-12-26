import type { AgentState } from '@lobechat/agent-runtime';
import { GroupAgentBuilderIdentifier } from '@lobechat/builtin-tool-group-agent-builder';
import type { ToolDiscoveryConfig } from '@lobechat/context-engine';
import type { ContextFactRequest, GatheredContextFacts } from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';

import { resolveServerConnectorFeatures } from '@/server/modules/Mecha/ContextEngineering/providers';
import { resolveBuilderGroupId } from '@/server/services/toolExecution/serverRuntimes/groupAgentBuilderTarget';

import type { RuntimePromptContext } from '../context';

interface ServerContextFactInput {
  activeDeviceId?: string;
  ctx: RuntimePromptContext;
  /** Tools the next request offers. */
  enabledToolIds: string[];
  executionTarget?: string;
  messages: UIChatMessage[];
  state: AgentState;
  toolDiscoveryConfig?: ToolDiscoveryConfig;
}

/** What a run tells `gatherContextFacts` about itself. */
export const contextFactRequest = async ({
  activeDeviceId,
  ctx,
  enabledToolIds,
  executionTarget,
  messages,
  state,
  toolDiscoveryConfig,
}: ServerContextFactInput): Promise<ContextFactRequest> => {
  const { origin, principal, world } = state;
  const agent = world?.agent;
  const topicId = ctx.topicId ?? origin?.topicId;
  const workspaceId = origin?.workspaceId ?? ctx.workspaceId;
  // `<current_group_context>` must describe the group the builder tools will
  // write to — after a `createGroup` that is the new group, not the pinned one.
  const editingGroupId =
    ctx.serverDB && ctx.userId && enabledToolIds.includes(GroupAgentBuilderIdentifier)
      ? await resolveBuilderGroupId({
          db: ctx.serverDB,
          editingGroupId: origin?.editingGroupId,
          threadId: origin?.threadId,
          topicId,
          userId: ctx.userId,
          workspaceId,
        })
      : origin?.editingGroupId;

  return {
    activeDeviceId,
    agent: {
      chatConfig: agent?.chatConfig,
      description: agent?.description,
      name: agent?.name,
      slug: agent?.slug,
      title: agent?.title,
    },
    agentId: origin?.agentId,
    disabledPluginIds: world?.disabledPluginIds,
    editingAgentId: origin?.editingAgentId,
    editingGroupId,
    enabledToolIds,
    executionTarget,
    features: resolveServerConnectorFeatures(),
    includeRecentAgents: origin?.trigger !== 'channel',
    isSubAgent: origin?.lineage?.isSubAgent === true,
    mentionedAgents: (state as any).initialContext?.initialContext?.mentionedAgents,
    messages,
    shareVisitor: principal?.actor?.shareVisitor ?? ctx.agentShareVisitor,
    toolDiscoveryConfig,
    topicId,
    workspaceId,
  };
};

/** The facts, by the names the message pipeline takes them under. */
export const factsInput = (
  {
    agentDocumentChanges,
    agentDocuments,
    revokedDocumentReads,
    step,
    variables,
  }: GatheredContextFacts,
  { binding }: AgentState,
) => ({
  additionalVariables: {
    ...binding?.device?.systemInfo,
    ...variables,
    // Only override the generator's 'en-US' locale fallback when the user info
    // fetch actually resolved a language — an empty string would render blank.
    ...(variables.language && { locale: variables.language as string }),
  },
  // The agent's own accounts + inbox, as first-class state. This is what
  // replaces a resident mailbox tool: the model is told who it is and what
  // arrived instead of having to ask.
  agentAccountContext: step.agentAccountContext,
  agentDocumentChanges,
  agentDocuments,
  agentManagementContext: step.agentManagementContext,
  revokedDocumentReads,
  ...(step.agentBuilderContext && { agentBuilderContext: step.agentBuilderContext }),
  ...(step.groupAgentBuilderContext && { groupAgentBuilderContext: step.groupAgentBuilderContext }),
  ...(step.workspaceContext && { workspaceContext: step.workspaceContext }),
});
