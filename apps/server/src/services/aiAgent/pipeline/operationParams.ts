import type { OperationCreationParams } from '@/server/services/agentRuntime/types';

import type { OperationInitSlots } from '../../agentRuntime/AgentRuntimeService/operationInitSlots';
import type { ExecRunContext, InternalExecAgentParams } from '../types';
import type { StartOperationInput } from './startOperation';

/** What a turn asks for, apart from how its operation is created and scheduled. */
export type OperationRequest = Pick<
  StartOperationInput,
  | 'additionalContexts'
  | 'apiKeyId'
  | 'autoSkillIds'
  | 'botContext'
  | 'botPlatformContext'
  | 'clientIp'
  | 'clientProtocol'
  | 'disabledPluginIds'
  | 'discordContext'
  | 'enableExpertise'
  | 'engineNote'
  | 'evalContext'
  | 'evalRuntime'
  | 'includeFinalState'
  | 'initialLlmCalls'
  | 'initialStepCount'
  | 'maxLlmCalls'
  | 'maxSteps'
  | 'oauthClientId'
  | 'operationId'
  | 'operationTaskId'
  | 'parentOperationId'
  | 'runtimePrompt'
  | 'shareGrantChatConfig'
  | 'stream'
  | 'timeLimitMs'
  | 'toolChoice'
  | 'userAgent'
  | 'userInterventionConfig'
  | 'userTimezone'
>;

/** What a continuation or a group member takes over from the run it belongs to. */
export interface InheritedOperationFacts {
  artboardWorksAccepted?: boolean;
  editingGroupId?: string;
  fileWorksAccepted?: boolean;
  imageToolErrorCardAccepted?: boolean;
  llmExecutor?: InternalExecAgentParams['llmExecutor'];
  userId: string;
  workspaceId?: string;
}

/**
 * The run as its operation state is built from it. How the
 * operation is stored, scheduled and continued is the caller's.
 */
export const buildOperationParams = (
  ctx: ExecRunContext,
  input: OperationRequest,
  { modelCapabilities, ...initSlots }: OperationInitSlots,
  inherited: InheritedOperationFacts,
): OperationCreationParams => {
  const {
    agentConfig,
    appContext,
    assistantMessageId,
    canUseDevice,
    deviceAccessReason,
    model,
    parentMessageId,
    provider,
    resolvedAgentId,
    shareGate,
    topicEditingGroupId,
    topicId,
    trigger,
    userMessageId,
  } = ctx;
  const {
    additionalContexts,
    apiKeyId,
    autoSkillIds,
    botContext,
    botPlatformContext,
    clientIp,
    disabledPluginIds,
    discordContext,
    engineNote,
    enableExpertise,
    evalContext,
    evalRuntime,
    initialLlmCalls,
    initialStepCount,
    maxLlmCalls,
    maxSteps,
    oauthClientId,
    operationId,
    operationTaskId,
    parentOperationId,
    runtimePrompt,
    shareGrantChatConfig,
    stream,
    timeLimitMs,
    toolChoice,
    userAgent,
    userInterventionConfig,
    userTimezone,
  } = input;
  // A builder topic continued from another surface (scope `main`, an approval
  // resume) arrives without the group it edits; the group the topic was opened
  // on stands in, so the run still knows its target.
  const editingGroupId =
    (appContext?.scope === 'group_agent_builder' ? appContext.editingGroupId : undefined) ||
    topicEditingGroupId;

  return {
    ...initSlots,
    acceptsArtboardWorks: inherited.artboardWorksAccepted,
    acceptsFileWorks: inherited.fileWorksAccepted,
    acceptsImageToolErrorCard: inherited.imageToolErrorCardAccepted,
    clientProtocol: input.clientProtocol,
    includeFinalState: input.includeFinalState,
    llmExecutor: inherited.llmExecutor,
    agentConfig,
    isolatedVisitorUserId: ctx.isolatedVisitorUserId,
    agentShareVisitor: shareGate
      ? {
          agentId: shareGate.agentId,
          // Mirrors `shareConfig.allowReadMemory` so `BuiltinToolsExecutor`
          // can re-check the memory tool's grant at dispatch time (the
          // actual chokepoint) via `isShareBlockedBuiltinDispatch`.
          allowReadMemory: shareGate.shareConfig.allowReadMemory,
          // Re-applied at dispatch by the device-builtin and device-only MCP
          // gates, so they decide exactly as the assembled tool set did.
          canUseDevice: shareGate.canUseDevice,
          // Mirrors `shareConfig.toolGrants` so tool runtimes resolved
          // outside `toolManifestMap` (e.g. `activateSkill`, which queries
          // builtin/DB skills by name) can enforce the same allowlist.
          toolGrants: shareGate.shareConfig.toolGrants,
          // Sourced from the agent's OWN persisted assignment
          // (`agentConfig.knowledgeBases`, already blanked in `resolveRunAgent`),
          // never from visitor input. Lets `isShareBlockedBuiltinDispatch` scope
          // `builtin-knowledge-base.viewKnowledgeBase`'s `id` argument to
          // knowledge bases actually mounted on this agent.
          knowledgeBaseIds: (agentConfig.knowledgeBases ?? [])
            .filter((kb: { enabled?: boolean | null; id?: string | null }) => kb.enabled && kb.id)
            .map((kb: { id?: string | null }) => kb.id as string),
          // The share instance this run was authorized against. Re-read (not
          // reused) at every step boundary by
          // `AgentRuntimeService.executeStep` via
          // `isShareRunStillAuthorized`, so a revocation
          // committed mid-run is caught at the next step instead of only at
          // creation time. See `AgentShareGate.shareId`'s JSDoc for why the
          // id itself is the revocation token.
          shareId: shareGate.shareId,
          // Mirrors `shareConfig.skillGrants` so the skill runtime can
          // re-check every load against the SAME allowlist the skill pool was
          // assembled from. Assembly alone is not enough: `activateSkill`
          // resolves a model-supplied skill NAME, so a name the pool never
          // offered still reaches the runtime.
          skillGrants: shareGate.shareConfig.skillGrants,
          visitorFence: shareGate.visitorFence,
          visitorScope: shareGate.visitorScope,
          visitorUserId: shareGate.visitorUserId,
        }
      : undefined,
    autoSkillIds,
    disabledPluginIds,
    shareGrantChatConfig,
    userTimezone,
    appContext: {
      // Background self-iteration runs execute under a builtin slug (so they
      // inherit the builtin agent's tools / systemRole / model), but their
      // resource tools and receipts must attribute to the *reviewed* user
      // agent, which rides on the marker. Prefer it so the tool-execution
      // context (state.origin.agentId) targets the reviewed agent; ordinary
      // runs (no marker) fall back to the resolved executing agent.
      agentId: appContext?.agentSignal?.agentId ?? resolvedAgentId,
      assistantMessageId,
      // Propagate the originating request's client IP / user agent into
      // state.metadata (via the `...appContext` spread in createOperation) so
      // downstream LLM-call metadata can carry them for auditing and spend
      // attribution.
      apiKeyId,
      clientIp,
      oauthClientId,
      userAgent,
      // When scope === 'agent_builder', agentId stays as the builder builtin so
      // message ownership and queryUiMessages remain correct. editingAgentId
      // carries the actual editing target separately; only the AgentBuilder server
      // runtime reads it, keeping the rest of the pipeline unaffected.
      ...(appContext?.scope === 'agent_builder' && appContext?.editingAgentId
        ? { editingAgentId: appContext.editingAgentId }
        : {}),
      // Mirror of the above for the Group Agent Builder panel: the run is
      // owned by the builtin builder agent, so the edited group only rides
      // here. Read by the group-agent-builder server runtime and by the
      // `<current_group_context>` injector.
      //
      // An intervention continuation arrives without the group (the parked
      // run's client is gone), so the parked operation's durable target
      // stands in — the same inheritance `fileWorks` / `memberRuntimeEnd`
      // already use. An explicit request value always wins.
      ...(editingGroupId || inherited.editingGroupId
        ? { editingGroupId: editingGroupId ?? inherited.editingGroupId }
        : {}),
      // Run-scoped Agent Signal marker for background self-iteration / memory
      // runs — lands in state.origin.signal so the completion path can
      // project receipts/briefs. Undefined for ordinary chat runs.
      ...(appContext?.agentSignal ? { agentSignal: appContext.agentSignal } : {}),
      defaultTaskAssigneeAgentId: appContext?.defaultTaskAssigneeAgentId,
      documentId: appContext?.documentId,
      engineNote,
      groupId: appContext?.groupId,
      isSubAgent: appContext?.isSubAgent,
      // Persist the orchestration role on state.metadata so the
      // inactivity-watchdog abandon path can distinguish an isolated group
      // member ('member') from a genuine callSubAgent child.
      orchestrationRole: appContext?.orchestrationRole,
      projectId: appContext?.projectId,
      scope: appContext?.scope,
      sessionId: appContext?.sessionId,
      sourceMessageId: userMessageId ?? parentMessageId ?? undefined,
      // Live-progress anchor for a callSubAgent child — carries the parked
      // parent's operationId + placeholder tool message so the child's step
      // loop can stream its running totals down the parent's gateway channel.
      subAgentProgress: appContext?.subAgentProgress,
      taskId: operationTaskId,
      threadId: appContext?.threadId,
      topicId,
      trigger,
    },
    botContext,
    botPlatformContext,
    deviceAccessPolicy: { canUseDevice, reason: deviceAccessReason },
    discordContext,
    additionalContexts,
    evalContext,
    evalRuntime,
    runtimePrompt,
    toolChoice,
    enableExpertise,
    initialLlmCalls,
    initialStepCount,
    maxLlmCalls,
    maxSteps,
    timeLimitMs,
    modelRuntimeConfig: { ...modelCapabilities, model, provider },
    operationId,
    parentOperationId,
    stream,
    userId: inherited.userId,
    userInterventionConfig,
    workspaceId: inherited.workspaceId,
  };
};
