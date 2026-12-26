import { getLegacyDisabledBuiltinToolIds } from '@lobechat/builtin-tools';
import { getLegacyDisabledBuiltinSkillIds } from '@lobechat/mecha/builtinSkillGate';
import {
  agentShareFileAccessScope,
  type AgentShareVisitorIds,
  ordinaryFileAccessScope,
  type UIChatMessage,
} from '@lobechat/types';
import debug from 'debug';

import {
  resolveShareAutoAgentGrants,
  restoreShareGate,
} from '@/business/server/agent-share/runtime';
import type { MessageModel } from '@/database/models/message';
import { DocumentService } from '@/server/services/document';
import {
  WEBHOOK_ROUTE_TOOL_UNAVAILABLE,
  webhookRouteGrantKey,
} from '@/server/services/inboundWebhook/routeGrant';

import type { RunFacts } from '../runFacts';
import type { AgentShareGate } from '../shareGate/types';
import type { ExecRunContext, InternalExecAgentParams } from '../types';
import type { ClaimedApprovalResume } from './approvalResume';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveIsolatedAgentConfig } from './isolatedVisitor';
import {
  buildOperationInitRequest,
  type OperationInitRequest,
  type OperationInitResult,
  runOperationInit,
} from './operationInit';
import { createHistoryMessagesLoader } from './operationPrep';
import { type ResolvedRunAgentConfig, resolveRunAgentConfig } from './resolveRunAgentConfig';
import { resolveRunSettings } from './runSettings';
import { traceSendStage } from './sendTracing';
import { bindTopicWorkingDirectory } from './topicWorkingDirectory';
import type { TurnSetupResult } from './turnSetup';

const log = debug('lobe-server:ai-agent-service');

/** The agent a run executes, as far as it is known before the turn has rows. */
export type RunAgent = ResolvedRunAgentConfig & { shareGate?: AgentShareGate };

/**
 * Stages 1–2.5: the effective agent config of this run (see
 * `pipeline/resolveRunAgentConfig`), narrowed to what a share visitor may use.
 */
export const resolveRunAgent = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  {
    runFacts,
    throwIfExecutionAborted,
    visitor,
  }: {
    runFacts: RunFacts;
    throwIfExecutionAborted: (stage: string) => Promise<void>;
    /** Whose share is read again, for a run that goes on: `params` has no gate then. */
    visitor?: AgentShareVisitorIds;
  },
): Promise<RunAgent> => {
  const requestedShareGate = params.shareGate;
  const shareVisitor = visitor ?? requestedShareGate;
  const agent = await traceSendStage('agent_config', () =>
    resolveRunAgentConfig(
      {
        db: deps.db,
        includeShareVisitor: !!deps.topicModel.includesShareVisitors,
        resolveAgentConfigOrThrow: (identifier) =>
          params.isolatedVisitorUserId
            ? resolveIsolatedAgentConfig(deps, params, identifier, runFacts)
            : deps.resolveAgentConfigOrThrow(identifier, runFacts),
        runFacts,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      },
      {
        appContext: params.appContext,
        chatConfigOverride: params.chatConfigOverride,
        preserveThinkingOverride: params.preserveThinkingOverride,
        agentConfigSnapshot: params.agentConfigSnapshot,
        snapshotFollowsCallerDevice: params.snapshotFollowsCallerDevice,
        identifier: (params.agentId || params.slug)!,
        instructions: params.instructions,
        isolatedVisitorUserId: params.isolatedVisitorUserId,
        modelOverride: params.model,
        providerOverride: params.provider,
        shareVisitorUserId: shareVisitor?.visitorUserId,
        throwIfExecutionAborted,
        toolModeOverride: params.toolModeOverride,
      },
    ),
  );

  // Routed webhook delivery requires tool execution; fail fast if tools are disabled.
  if (params[webhookRouteGrantKey] && params.disableTools)
    throw new Error(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
  if (!shareVisitor && !params.isolatedVisitorUserId) return agent;

  const { agentConfig } = agent;
  // Share-visitor runs must never see the creator's files/knowledge bases.
  // Applied to the resolved config before anything downstream (knowledge
  // flags, tools engine, context snapshot) reads it.
  // Written in place: `agentConfig` is threaded by reference, so a filtered copy
  // would silently diverge.
  agentConfig.files = [];
  agentConfig.knowledgeBases = [];
  if (!shareVisitor) return agent;

  // Resolve `autoGrantAgentTools` against this run's Agent config before any
  // stage reads the share's grants. Use `shareGrantChatConfig` so the forced
  // Agent-mode execution upgrade does not silently widen legacy Chat shares.
  const scope = {
    agent: {
      autoSkillIds: agent.autoSkillIds,
      chatConfig: agent.shareGrantChatConfig ?? agentConfig.chatConfig,
      createdAt: agentConfig.createdAt,
      disabledPluginIds: agent.disabledPluginIds,
      plugins: agentConfig.plugins,
    },
    db: deps.db,
    listLobehubSkillProviderIds: async () =>
      (await deps.getMarketService()).listLobehubSkillProviderIds(),
    userId: deps.userId,
    workspaceId: deps.workspaceId,
  };
  const shareGate = requestedShareGate
    ? await resolveShareAutoAgentGrants(requestedShareGate, scope)
    : await restoreShareGate(shareVisitor, scope);
  return { ...agent, shareGate };
};

/** What the turn's rows were written with, as far as a later stage reads it. */
export type RunTurn = Pick<
  TurnSetupResult,
  | 'assistantMessageId'
  | 'canUseDevice'
  | 'deviceAccessReason'
  | 'editingAgentId'
  | 'isFixedDeviceTarget'
  | 'model'
  | 'priorMessages'
  | 'projectId'
  | 'provider'
  | 'requestTriggerMetadata'
  | 'requestedDeviceId'
  | 'runAttachments'
  | 'selfMessageIds'
  | 'topicBoundDeviceId'
  | 'topicEditingGroupId'
  | 'topicId'
  | 'userMessageId'
>;

/**
 * Shared context for the extracted execAgent pipeline stages (`pipeline/*`).
 * Built after the turn rows exist so every stage sees the persisted anchors;
 * `agentConfig` stays the same mutable object so stage systemRole appends
 * remain visible to `createOperation`.
 */
export const buildRunContext = (
  params: InternalExecAgentParams,
  agent: RunAgent,
  turn: RunTurn,
  runFacts: RunFacts,
): ExecRunContext => {
  const { appContext } = params;
  return {
    agentConfig: agent.agentConfig,
    // Facts the turn resolved (builder target, project) ride on the context so
    // every later stage — and the frozen operation origin — reads one value.
    appContext:
      (turn.editingAgentId && turn.editingAgentId !== appContext?.editingAgentId) ||
      turn.projectId !== appContext?.projectId
        ? {
            ...appContext,
            editingAgentId: turn.editingAgentId ?? appContext?.editingAgentId,
            projectId: turn.projectId,
          }
        : appContext,
    assistantMessageId: turn.assistantMessageId,
    autoSkillIds: agent.autoSkillIds,
    botContext: params.botContext,
    botPlatformContext: params.botPlatformContext,
    canUseDevice: turn.canUseDevice,
    deviceAccessReason: turn.deviceAccessReason,
    disabledPluginIds: agent.disabledPluginIds,
    discordContext: params.discordContext,
    isolatedVisitorUserId: params.isolatedVisitorUserId,
    model: turn.model,
    parentMessageId: params.parentMessageId,
    persistAgentId: agent.persistAgentId,
    prompt: params.prompt,
    provider: turn.provider,
    resolvedAgentId: agent.resolvedAgentId,
    runFacts,
    shareGate: agent.shareGate,
    topicEditingGroupId: turn.topicEditingGroupId,
    topicId: turn.topicId,
    trigger: params.trigger,
    userMessageId: turn.userMessageId,
    // Exactly what the user row was persisted with, so every stage reads the
    // message the way a later turn reads it back from history.
    userMessageMetadata:
      turn.userMessageId || params.reservedAssistantMessageId
        ? turn.requestTriggerMetadata
        : undefined,
  };
};

export interface RunInitInput {
  agent: RunAgent;
  /** The claimed human decision, when the run carries one on. */
  approval?: Pick<
    ClaimedApprovalResume,
    | 'approvalOwnerAssistantId'
    | 'approvedToolEntries'
    | 'resolvedToolResult'
    | 'resumeApprovalPlugin'
  > & { resumeParentMessage?: Awaited<ReturnType<MessageModel['findById']>> };
  operationTaskId?: string;
  params: InternalExecAgentParams;
  runContext: ExecRunContext;
  runFacts: RunFacts;
  throwIfExecutionAborted: (stage: string) => Promise<void>;
  turn: RunTurn;
}

export interface RunInit {
  enableExpertise: boolean;
  request: OperationInitRequest;
  /** Stages 5–18 — the tool surface and the message/context assembly. */
  run: (operationId: string) => Promise<OperationInitResult>;
  userTimezone?: string;
}

/**
 * The run's settings, and its init ready to run: the tool surface, the
 * message/context assembly, and the human decision a resumed approval turns
 * into the first context.
 */
export const prepareRunInit = async (
  deps: ExecAgentTurnDeps,
  {
    agent,
    approval,
    operationTaskId,
    params,
    runContext,
    runFacts,
    throwIfExecutionAborted,
    turn,
  }: RunInitInput,
): Promise<RunInit> => {
  const { agentConfig, disabledPluginIds, shareGate } = agent;
  const {
    appContext,
    evalRuntime,
    existingMessageIds = [],
    isolatedVisitorUserId,
    parentMessageId,
  } = params;
  const effectiveResume =
    !!params.resume ||
    !!params.resumeApproval ||
    !!params.resumeApprovals?.length ||
    !!params.resumeToolResult;

  // 4. Fetch user settings (memory config + timezone)
  const { enableExpertise, globalMemoryEnabled, uninstalledBuiltinIds, userTimezone } =
    await traceSendStage('run_settings', () =>
      resolveRunSettings({
        agentConfig,
        isolatedVisitorUserId,
        runFacts,
        shareGate,
        workspaceId: deps.workspaceId,
      }),
    );
  if (!shareGate && !params.exclusivePluginIds) {
    disabledPluginIds.push(
      ...getLegacyDisabledBuiltinSkillIds(uninstalledBuiltinIds, agent.builtinOverrides),
      ...getLegacyDisabledBuiltinToolIds(uninstalledBuiltinIds, agent.builtinOverrides),
    );
  }
  log(
    'execAgent: globalMemoryEnabled=%s, timezone=%s',
    globalMemoryEnabled,
    userTimezone ?? 'default',
  );

  // History loader shared by tool discovery (media-availability probe) and
  // the operation-prep message assembly (see `pipeline/operationPrep`).
  const loadHistoryMessages = createHistoryMessagesLoader(
    {
      db: deps.db,
      isolatedVisitorUserId,
      // Loads a visitor topic's history for a share run, and for a server entry
      // point whose models were opted in to visitor topics.
      isShareVisitorRun: !!shareGate || !!deps.topicModel.includesShareVisitors,
      messageModel: deps.messageModel,
      shareGate,
      userId: deps.userId,
      workspaceId: deps.workspaceId,
    },
    {
      appContext,
      effectiveResume,
      existingMessageIds,
      parentMessageId,
      // A run this start stopped may have saved more text since the turn was anchored.
      priorMessages: params.followsStoppedRun
        ? undefined
        : (turn.priorMessages as UIChatMessage[] | undefined),
      resumeParentMessage: approval?.resumeParentMessage,
      selfMessageIds: turn.selfMessageIds,
    },
  );

  const request = buildOperationInitRequest({
    additionalPluginIds: params.additionalPluginIds,
    taskId: operationTaskId,
    agentSlug: agent.agentSlug,
    approvalOwnerAssistantId: approval?.approvalOwnerAssistantId,
    approvedToolEntries: approval?.approvedToolEntries ?? [],
    attachedFileIds: params.fileIds,
    disableLocalSystem: params.disableLocalSystem,
    disableSelfFeedbackIntentTool: params.disableSelfFeedbackIntentTool,
    disableTools: params.disableTools,
    ephemeralUserMessage: params.ephemeralUserMessage,
    evalAllowedTools: evalRuntime?.allowedTools,
    evalConnectorSnapshots: evalRuntime?.connectorSnapshots,
    evalMemory: evalRuntime?.memory,
    exclusivePluginIds: params.exclusivePluginIds,
    existingMessageIds,
    files: params.files,
    functionTools: params.functionTools,
    globalMemoryEnabled,
    // When the user @-mentions agents (multi-mention, non-group), enable the
    // agent-management tool for this run so the supervisor can `callAgent` to
    // delegate.
    hasMentionedAgents: !appContext?.groupId && !!params.mentionedAgents?.length,
    isFixedDeviceTarget: turn.isFixedDeviceTarget,
    localDeviceId: params.localDeviceId,
    requireDevice: params.requireDevice,
    mentionedAgents: params.mentionedAgents,
    parentMessageId,
    prompt: params.prompt,
    requestedTopicId: appContext?.topicId ?? undefined,
    requestTrigger: turn.requestTriggerMetadata.trigger,
    requestedDeviceId: turn.requestedDeviceId,
    resumeApproval: params.resumeApproval,
    resumeApprovalPlugin: approval?.resumeApprovalPlugin,
    resumeApprovals: params.resumeApprovals,
    resume: params.resume,
    resumeFromHistory: effectiveResume || !!params.suppressUserMessage,
    resumeToolResult: approval?.resolvedToolResult,
    runAttachments: turn.runAttachments,
    selectedSkillIds: params.selectedSkillIds,
    selectedToolIds: params.selectedToolIds,
    topicBoundDeviceId: turn.topicBoundDeviceId,
    viewedGoal: appContext?.viewedGoal,
  });

  return {
    enableExpertise,
    request,
    run: (operationId) =>
      traceSendStage('operation_init', () =>
        runOperationInit(
          {
            agentDocumentsService: deps.agentDocumentsService,
            agentModel: deps.agentModel,
            bindTopicWorkingDirectory: (p) =>
              bindTopicWorkingDirectory({ topicModel: deps.topicModel }, p),
            composioService: deps.composioService,
            connectorModel: deps.connectorModel,
            connectorToolModel: deps.connectorToolModel,
            db: deps.db,
            getMarketService: () => deps.getMarketService(runFacts),
            loadHistoryMessages,
            messageModel: deps.messageModel,
            pluginModel: deps.pluginModel,
            readFileContent: async (fileId) =>
              (
                await new DocumentService(deps.db, deps.userId, deps.workspaceId).parseFile(
                  fileId,
                  shareGate ? agentShareFileAccessScope(shareGate) : ordinaryFileAccessScope,
                )
              ).content ?? undefined,
            throwIfExecutionAborted,
            topicModel: deps.topicModel,
            userId: deps.userId,
            workspaceId: deps.workspaceId,
          },
          runContext,
          request,
          operationId,
        ),
      ),
    userTimezone,
  };
};
