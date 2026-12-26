import type { SandboxStorageClaim } from '@lobechat/builtin-tool-cloud-sandbox';
import { getLegacyDisabledBuiltinToolIds } from '@lobechat/builtin-tools';
import { ChannelIdentifier } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { getLegacyDisabledBuiltinSkillIds } from '@lobechat/mecha/builtinSkillGate';
import { buildSentAt } from '@lobechat/prompts';
import type {
  AgentSenderMetadata,
  ExecAgentResult,
  UIChatMessage,
  UserInterventionConfig,
} from '@lobechat/types';
import {
  agentShareFileAccessScope,
  ordinaryFileAccessScope,
  shareSpendOrigin,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import {
  deriveAgentInterventionContinuationMessageId,
  deriveAgentInterventionContinuationOperationId,
} from '@/business/server/agent-run/agentInterventionIdentity';
import { resolveShareAutoAgentGrants } from '@/business/server/agent-share/runtime';
import type { AgentModel } from '@/database/models/agent';
import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { ConnectorModel } from '@/database/models/connector';
import type { ConnectorToolModel } from '@/database/models/connectorTool';
import type { MessageModel } from '@/database/models/message';
import type { PluginModel } from '@/database/models/plugin';
import type { TopicModel } from '@/database/models/topic';
import { appEnv } from '@/envs/app';
import type { AgentConfigWithId } from '@/server/services/agent';
import type { AgentDocumentsService } from '@/server/services/agentDocuments';
import type { AgentRuntimeService } from '@/server/services/agentRuntime';
import { getAbortError, throwIfAborted } from '@/server/services/agentRuntime/abort';
import { visitorRunOwnerOf } from '@/server/services/agentRuntime/runOwner';
import { scheduleAgentSpaceMigration } from '@/server/services/agentSpace';
import type { ComposioService } from '@/server/services/composio';
import { DocumentService } from '@/server/services/document';
import {
  WEBHOOK_ROUTE_TOOL_UNAVAILABLE,
  webhookRouteGrantKey,
} from '@/server/services/inboundWebhook/routeGrant';
import { approvedCredentialReferences } from '@/server/services/managedDeviceCredential/approval';
import type { MarketService } from '@/server/services/market';

import { createRunFacts, type RunFacts } from '../runFacts';
import { resolveSentAt } from '../sentAt';
import { assertAgentRelayHop } from '../sourceAttribution';
import type { ExecRunContext, InternalExecAgentParams } from '../types';
import type { ApprovalClaimState } from './approvalResume';
import { claimApprovalResume, tryReuseInterventionContinuation } from './approvalResume';
import { shouldDeferOperationInit } from './deferInitGate';
import { dispatchHeteroAgent } from './heteroDispatch';
import {
  buildOperationInitRequest,
  runOperationInit,
  toPersistedInitRequest,
} from './operationInit';
import { createHistoryMessagesLoader } from './operationPrep';
import { resolveRunAgentConfig } from './resolveRunAgentConfig';
import { loadResumeParentMessage } from './resumeParent';
import { bindRunFee, claimRunFee, type RunFeeClaim, shouldHoldRunFee } from './runFee';
import { resolveRunSettings } from './runSettings';
import { bindRunSlot, claimRunSlot, resolveRunSlotPolicy, type RunSlotClaim } from './runSlot';
import { traceSendStage } from './sendTracing';
import { startOperation, type StartOperationInit } from './startOperation';
import { resolveRunStartingModel } from './topicModelPin';
import { bindTopicWorkingDirectory } from './topicWorkingDirectory';
import { setupTurn } from './turnSetup';

const log = debug('lobe-server:ai-agent-service');

/**
 * Everything one {@link execAgentTurn} reads from its owning `AiAgentService`:
 * the user/workspace-scoped models and services, plus the service methods the
 * turn calls back into.
 */
export interface ExecAgentTurnDeps {
  agentDocumentsService: AgentDocumentsService;
  agentModel: AgentModel;
  agentOperationModel: AgentOperationModel;
  agentRuntimeService: AgentRuntimeService;
  composioService: ComposioService;
  connectorModel: ConnectorModel;
  connectorToolModel: ConnectorToolModel;
  db: LobeChatDatabase;
  getMarketService: (
    runFacts?: RunFacts,
    options?: { sandboxStorage: SandboxStorageClaim },
  ) => Promise<MarketService>;
  messageModel: MessageModel;
  pluginModel: PluginModel;
  resolveAgentConfigOrThrow: (
    identifier: string,
    runFacts?: Pick<RunFacts, 'userSettings'>,
  ) => Promise<AgentConfigWithId>;
  resolveDeviceWorkspaceId: (deviceId: string | undefined) => Promise<string | undefined>;
  resolveOperationTaskId: (idOrIdentifier?: string | null) => Promise<string | undefined>;
  resolveSourceAgentSnapshot: (
    destinationAgentId: string,
    sourceOperationId?: string,
  ) => Promise<AgentSenderMetadata | undefined>;
  retirePendingApprovalOperation: (operationId: string) => Promise<void>;
  topicModel: TopicModel;
  userId: string;
  withholdGatewayToken: boolean;
  workspaceId?: string;
}

/**
 * Run one agent turn once the topic-start reservation (if any) is held: resolve
 * the run's agent config, claim a resumed human decision, set up the turn rows,
 * then either dispatch a heterogeneous agent or initialise and start the
 * operation on the agent runtime.
 */
export const execAgentTurn = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  approvalClaim: ApprovalClaimState,
  runSlot: RunSlotClaim = {},
  runFee: RunFeeClaim = {},
  sharedRunFacts?: RunFacts,
): Promise<ExecAgentResult> => {
  const {
    [webhookRouteGrantKey]: webhookRouteGrant,
    additionalPluginIds,
    exclusivePluginIds,
    agentId,
    slug,
    prompt,
    isolatedVisitorUserId,
    autoStart = true,
    botContext,
    botSender,
    createdThreadId,
    externalOrigin,
    apiKeyId,
    oauthClientId,
    clientIp,
    userAgent,
    deviceId: requestedDeviceId,
    requireDevice,
    localDeviceId,
    sourceDeviceId,
    botPlatformContext,
    discordContext,
    existingMessageIds = [],
    fileIds: attachedFileIds,
    files,
    functionTools,
    builtinTools,
    hooks,
    instructions,
    chatConfigOverride,
    preserveThinkingOverride,
    toolModeOverride,
    model: modelOverride,
    provider: providerOverride,
    stream,
    title,
    steer,
    trigger,
    cronJobId,
    webhookThread,
    openedByTopicId,
    extensions,
    taskId,
    additionalContexts,
    evalContext,
    evalRuntime,
    runtimePrompt,
    toolChoice,
    maxSteps,
    timeLimitMs,
    disableLocalSystem,
    initialLlmCalls,
    initialStepCount,
    signal,
    userInterventionConfig: requestedUserInterventionConfig = { approvalMode: 'headless' },
    userMessage,
    queueRetries,
    queueRetryDelay,
    parentMessageId,
    parentOperationId,
    resume,
    resumeApproval,
    resumeApprovals,
    resumeToolResult,
    approvalResolutionRequestId: providedApprovalResolutionRequestId,
    approvalSourceOperationId: providedApprovalSourceOperationId,
    selectedSkillIds,
    selectedToolIds,
    shareGate: requestedShareGate,
    mentionedAgents,
    suppressUserMessage,
    ephemeralUserMessage,
  } = params;

  // The moment this turn was sent, stamped on its user message as `sentAt`.
  const sentAtClock = params.sentAt ?? new Date();

  // Agent Share visitor runs execute under the CREATOR's credentials but are
  // approved by the VISITOR: granting a tool grants its normal approval
  // flow, so the run honors the visitor's own approval mode (sent by the
  // share client, see `shareChat.execAgent`) and parks intervention-gated
  // calls for the visitor to resolve on the share page.
  //
  // A share caller that sends no config falls back to `manual`, never to
  // this method's `headless` default: `headless` auto-runs `'required'`
  // calls, which would grant a consent nobody gave.
  const userInterventionConfig: UserInterventionConfig = requestedShareGate
    ? (params.userInterventionConfig ?? { approvalMode: 'manual' })
    : requestedUserInterventionConfig;

  // Honour client-minted row ids on a FRESH send only. Resume / regeneration
  // replays reach this method too (resumeApproval, resumeToolResult,
  // parentMessageId), and a replayed id there would collide with the row the
  // original send already created — so those paths drop the ids defensively
  // rather than trusting every caller to omit them.
  const interventionResumeCount = [resumeApproval, resumeApprovals, resumeToolResult].filter(
    Boolean,
  ).length;
  if (interventionResumeCount > 1) {
    throw new Error(
      'Only one of resumeApproval, resumeApprovals, or resumeToolResult may be provided',
    );
  }

  const isResumeLike =
    !!resume ||
    !!resumeApproval ||
    !!resumeApprovals?.length ||
    !!resumeToolResult ||
    !!parentMessageId;
  const clientIds = isResumeLike ? undefined : params.clientIds;

  // A restricted dispatch may only narrow an already-authorized visitor turn.
  // Never opt ordinary models into visitor topics or treat this as a share grant.
  if (
    isolatedVisitorUserId !== undefined &&
    (!isolatedVisitorUserId.trim() ||
      !deps.topicModel.includesShareVisitors ||
      !params.appContext?.topicId ||
      !params.agentConfigSnapshot ||
      requestedShareGate ||
      exclusivePluginIds?.length !== 1 ||
      exclusivePluginIds[0] !== ChannelIdentifier ||
      attachedFileIds?.length ||
      files?.length ||
      functionTools?.length ||
      existingMessageIds.length ||
      requestedDeviceId ||
      localDeviceId ||
      requireDevice ||
      taskId ||
      evalRuntime ||
      evalContext ||
      mentionedAgents?.length ||
      isResumeLike)
  )
    throw new Error('Invalid isolated visitor dispatch');
  const appContext: InternalExecAgentParams['appContext'] = isolatedVisitorUserId
    ? { topicId: params.appContext?.topicId }
    : params.appContext;

  // Validate that either agentId or slug is provided
  if (!agentId && !slug) {
    throw new Error('Either agentId or slug must be provided');
  }

  // Determine the identifier to use (agentId takes precedence)
  const identifier = agentId || slug!;

  if (params.reservedOperationId) {
    const reserved = await deps.agentOperationModel.findById(params.reservedOperationId);
    if (
      !reserved ||
      reserved.status !== 'idle' ||
      reserved.agentId !== agentId ||
      reserved.topicId !== appContext?.topicId ||
      reserved.userId !== deps.userId ||
      (reserved.workspaceId ?? undefined) !== deps.workspaceId
    )
      throw new Error('The reserved operation does not match this execution');
  }

  log('execAgent: identifier=%s, prompt=%s', identifier, prompt.slice(0, 50));

  const operationTaskId = await deps.resolveOperationTaskId(taskId ?? appContext?.taskId);

  const assistantMessageRef: { current?: string } = {};
  const updateAbortedAssistantMessage = async (errorMessage: string) => {
    if (!assistantMessageRef.current) return;

    try {
      await deps.messageModel.update(assistantMessageRef.current, {
        content: '',
        error: {
          body: {
            detail: errorMessage,
          },
          message: errorMessage,
          type: 'ServerAgentRuntimeError',
        },
      });
    } catch (error) {
      log(
        'execAgent: failed to update aborted assistant message %s: %O',
        assistantMessageRef.current,
        error,
      );
    }
  };
  const throwIfExecutionAborted = async (stage: string) => {
    if (!signal?.aborted) return;

    const error = getAbortError(signal, `Agent execution aborted during ${stage}`);
    await updateAbortedAssistantMessage(error.message);
    throw error;
  };

  throwIfAborted(signal, 'Agent execution aborted before startup');

  // One reader for the facts that cannot change within this turn, created
  // before the first stage that reads one so every stage shares the read.
  // The caller may pass the reader it created before the topic-start
  // reservation, whose topic read this turn then reuses.
  const runFacts =
    sharedRunFacts ??
    createRunFacts({ db: deps.db, userId: deps.userId, workspaceId: deps.workspaceId });

  // Stages 1–2.5 — resolve the effective agent config for this run
  // (see `pipeline/resolveRunAgentConfig`).
  const {
    agentConfig,
    agentSlug,
    assistantAgentId,
    autoSkillIds,
    builtinOverrides,
    canManageAgent,
    conversationAgentId,
    disabledPluginIds,
    isPublicWorkspaceAgent,
    memberDeviceOverride,
    persistAgentId,
    resolvedAgentId,
    shareGrantChatConfig,
  } = await traceSendStage('agent_config', () =>
    resolveRunAgentConfig(
      {
        db: deps.db,
        includeShareVisitor: !!deps.topicModel.includesShareVisitors,
        resolveAgentConfigOrThrow: async (identifier) => {
          if (!isolatedVisitorUserId) return deps.resolveAgentConfigOrThrow(identifier, runFacts);

          // Check before even resolving conversation mode: that can update a
          // legacy topic. The starting model and turn setup reuse this read.
          const topicId = appContext?.topicId;
          if (!topicId || !params.agentConfigSnapshot)
            throw new Error('Invalid isolated visitor dispatch');
          const topic = await runFacts.topic(topicId, () => deps.topicModel.findById(topicId));
          if (
            topic?.senderId !== isolatedVisitorUserId ||
            !topic.agentId ||
            (agentId && topic.agentId !== agentId)
          )
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Topic not found' });

          // The scoped identity read checks live ownership without loading the
          // owner's defaults, assigned knowledge or enabled file contents.
          const identity = await deps.agentModel.getAgentVisibilityMeta(topic.agentId);
          if (!identity || (!agentId && identity.slug !== identifier))
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });
          return {
            ...params.agentConfigSnapshot,
            id: topic.agentId,
            slug: null,
            userId: identity.userId,
            visibility: identity.visibility,
            workspaceId: deps.workspaceId ?? null,
          };
        },
        runFacts,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      },
      {
        appContext,
        chatConfigOverride,
        preserveThinkingOverride,
        agentConfigSnapshot: params.agentConfigSnapshot,
        snapshotFollowsCallerDevice: params.snapshotFollowsCallerDevice,
        identifier,
        instructions,
        isolatedVisitorUserId,
        modelOverride,
        providerOverride,
        shareVisitorUserId: requestedShareGate?.visitorUserId,
        throwIfExecutionAborted,
        toolModeOverride,
      },
    ),
  );

  // Routed webhook delivery requires tool execution; fail fast if tools are disabled.
  if (webhookRouteGrant && params.disableTools) throw new Error(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);

  // Share-visitor runs must never see the creator's files/knowledge bases.
  // Applied to the resolved config before anything downstream (knowledge
  // flags, tools engine, context snapshot) reads it.
  // Written in place: `agentConfig` is threaded by reference, so a filtered copy
  // would silently diverge.
  if (requestedShareGate || isolatedVisitorUserId) {
    agentConfig.files = [];
    agentConfig.knowledgeBases = [];
  }

  // Each run brings part of the agent's documents into its dedicated space, in
  // the background (see `services/agentSpace`). A share visitor runs someone
  // else's agent, so their runs leave its documents alone.
  if (!requestedShareGate && !isolatedVisitorUserId) {
    scheduleAgentSpaceMigration({
      agentId: resolvedAgentId,
      db: deps.db,
      userId: deps.userId,
      workspaceId: deps.workspaceId,
    });
  }

  // Resolve `autoGrantAgentTools` against this run's Agent config before any
  // stage reads the share's grants. Use `shareGrantChatConfig` so the forced
  // Agent-mode execution upgrade does not silently widen legacy Chat shares.
  const shareGate = requestedShareGate
    ? await resolveShareAutoAgentGrants(requestedShareGate, {
        agent: {
          autoSkillIds,
          chatConfig: shareGrantChatConfig ?? agentConfig.chatConfig,
          createdAt: agentConfig.createdAt,
          disabledPluginIds,
          plugins: agentConfig.plugins,
        },
        db: deps.db,
        listLobehubSkillProviderIds: async () =>
          (await deps.getMarketService()).listLobehubSkillProviderIds(),
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      })
    : undefined;

  // Before the turn writes any row: a refused send leaves nothing behind.
  const runOwner = visitorRunOwnerOf(shareGate) ?? {
    userId: deps.userId,
    workspaceId: deps.workspaceId,
  };
  await claimRunSlot(runSlot, {
    heldBy: params.runSlotHolderId,
    owner: runOwner,
    policy: resolveRunSlotPolicy(params, { agentConfig, workspaceId: runOwner.workspaceId }),
  });
  // The fee is judged on the model this turn runs on, which a reused topic may pin
  // over the agent's default; turn setup reuses the topic read here.
  const startingModel = await resolveRunStartingModel(deps, {
    agentConfig,
    modelOverride,
    providerOverride,
    resolvedAgentId,
    runFacts,
    topicId: appContext?.topicId,
  });
  await claimRunFee(runFee, {
    ...(shareGate && shareSpendOrigin(shareGate)),
    hold: shouldHoldRunFee(params, runOwner),
    model: startingModel.model,
    provider: shareGate?.visitorScope?.provider ?? startingModel.provider,
    userId: runOwner.userId,
  });

  let resumeParentMessage: Awaited<ReturnType<MessageModel['findById']>>;

  // `resumeApproval` implies the same "load parent message + skip user
  // message creation" semantics as `resume`. Callers that go through the
  // tRPC router get `resume: true` via the router, but the service-level
  // API allows resumeApproval alone — fold both into a single effective
  // flag so downstream resume branches don't need to know about approval.
  // Normalize the single and batch approval forms into one list so every
  // branch below (validation, DB writes, resume context) has a single shape
  // to reason about. `resumeApproval` stays the wire format for one decision.
  const approvalDecisions = resumeApprovals?.length
    ? resumeApprovals
    : resumeApproval
      ? [resumeApproval]
      : [];

  const effectiveResume = resume || approvalDecisions.length > 0 || !!resumeToolResult;

  // Both resume and suppressUserMessage run the turn off existing history
  // instead of appending a new user message — share the message-construction
  // branches below. Resume-specific validation/approval stays gated on
  // `effectiveResume` only.
  const runFromHistory = effectiveResume || !!suppressUserMessage;

  if (effectiveResume) {
    resumeParentMessage = await loadResumeParentMessage(
      { messageModel: deps.messageModel },
      { appContext, parentMessageId },
    );
  }

  // Stages 2.6–2.7 — claim the human decision(s) before anything below reads
  // message history (see `pipeline/approvalResume`).
  const {
    approvalOwnerAssistantId,
    approvalSourceOperationId,
    approvalSourceToolMessageIds,
    approvedToolEntries,
    batchApprovalAnchorId,
    resumeApprovalPlugin,
    resolvedToolResult,
  } = await traceSendStage('approval_claim', () =>
    claimApprovalResume(
      {
        controlToolResult: (input) => deps.agentRuntimeService.controlCompletedToolResult(input),
        messageModel: deps.messageModel,
      },
      {
        appContext,
        approvalClaim,
        approvalDecisions,
        parentMessageId,
        providedApprovalResolutionRequestId,
        providedApprovalSourceOperationId,
        resumeApprovals,
        resumeParentMessage,
        resumeToolResult,
      },
    ),
  );

  const onOperationCreated = async (id: string) => {
    // A person approved these exact source rows on the card. A call the approval
    // policy lets through never parks, so it never reaches this continuation;
    // `authorizeDeviceCredential` records that grant itself after re-resolving it.
    const refs = shareGate
      ? []
      : await approvedCredentialReferences(
          approvedToolEntries,
          deps.userId,
          deps.workspaceId,
          approvalSourceOperationId,
          async (sourceId) => {
            const source = await deps.agentOperationModel.findOwnOperationById(sourceId);
            if (
              source?.topicId === appContext?.topicId &&
              source?.userId === deps.userId &&
              source.workspaceId === (deps.workspaceId ?? null)
            )
              return source.metadata;
          },
        );
    if (
      refs.length &&
      !(await deps.agentOperationModel.mergeMetadata(id, { managedCredentialApprovals: refs }))
    ) {
      throw new Error('Could not record managed credential approval');
    }
    // Approval continuations execute tools owned by an earlier assistant. Persist
    // those exact sources before dispatch; provider IDs and client operation IDs
    // alone cannot authorize an elicitation checkpoint.
    const sources = approvedToolEntries
      .filter(({ plugin }) => plugin.type === 'mcp')
      .map(({ plugin, toolMessageId }) => ({
        assistantMessageId: approvalOwnerAssistantId ?? resumeParentMessage?.parentId,
        toolCallId: plugin.toolCallId,
        toolMessageId,
      }));
    if (
      sources.length &&
      !(await deps.agentOperationModel.mergeMetadata(id, { mcpInvocationSources: sources }))
    )
      throw new Error('Could not persist MCP continuation identity');
    await params.onOperationCreated?.(id);
  };

  // Deterministic continuation identity for a generic (v2) approval claim.
  // Also consumed by the turn setup below: a crash-safe re-entry must find
  // the SAME assistant placeholder instead of minting a second turn.
  const continuationIdentity = providedApprovalResolutionRequestId
    ? {
        resolutionRequestId: providedApprovalResolutionRequestId,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      }
    : undefined;
  const continuationOperationId = continuationIdentity
    ? deriveAgentInterventionContinuationOperationId(continuationIdentity)
    : undefined;
  const continuationAssistantId = continuationIdentity
    ? deriveAgentInterventionContinuationMessageId(continuationIdentity)
    : undefined;

  const reusedContinuation = await tryReuseInterventionContinuation(
    {
      agentOperationModel: deps.agentOperationModel,
      agentRuntimeService: deps.agentRuntimeService,
      messageModel: deps.messageModel,
      userId: deps.userId,
      withholdGatewayToken: deps.withholdGatewayToken,
      workspaceId: deps.workspaceId,
    },
    {
      approvalClaim,
      approvalSourceOperationId,
      approvalSourceToolMessageIds,
      continuationAssistantId,
      continuationOperationId,
      parentMessageId,
      providedApprovalResolutionRequestId,
      resolvedAgentId,
      topicId: appContext?.topicId,
    },
  );
  if (reusedContinuation) return reusedContinuation;

  // Agent → agent attribution: resolve the launching run's agent into a
  // display snapshot once, before the turn rows exist, so the persisted user
  // message carries a self-contained sender block.
  const agentSender =
    params.agentSender ??
    (await deps.resolveSourceAgentSnapshot(resolvedAgentId, params.sourceOperationId));
  // Two agents told to report back to each other would otherwise wake each
  // other forever; past the bound a person has to step in.
  assertAgentRelayHop(agentSender);

  // When the user @-mentions agents (multi-mention, non-group), enable the
  // agent-management tool for this run so the supervisor can `callAgent` to
  // delegate. Mirrors the client runtime, which injects a callAgent manifest.
  // Single-mention takes a client-only deterministic-router path and never
  // reaches here. The delegation *context* (which agents were mentioned) is
  // injected separately via `initialContext.mentionedAgents` below.
  const hasMentionedAgents = !appContext?.groupId && !!mentionedAgents?.length;

  // When the user sent this turn, in the timezone of whoever is conversing (a
  // share visitor's own, not the creator's). An eval attempt is sent at its
  // case clock, in the case timezone.
  const sentAt = evalContext?.sessionDate
    ? Promise.resolve(buildSentAt(new Date(evalContext.sessionDate), evalContext.timezone ?? 'UTC'))
    : resolveSentAt(
        () => runFacts.userSettings(isolatedVisitorUserId ?? shareGate?.visitorUserId),
        sentAtClock,
      );

  // A continuation (an approval, an answered question) carries on the run it
  // replaces, so it stays on that run's machine. The request names no device
  // and has no user message to carry a source device, so without this an
  // `auto` Agent with several devices online started unrouted and its first
  // command failed with "No active device". A share visitor's run is routed
  // by its grant alone.
  const continuedDeviceId =
    effectiveResume && approvalSourceOperationId && !requestedDeviceId && !shareGate
      ? await deps.agentRuntimeService
          .findOperationDeviceId(approvalSourceOperationId)
          .catch(() => undefined)
      : undefined;

  // Stage 3 + shared turn setup — topic creation/reuse (with the pinned
  // model), device-access policy, hetero detection, attachment ingestion, and
  // the persisted user/assistant rows (see `pipeline/turnSetup`).
  const turn = await traceSendStage('turn_setup', () =>
    setupTurn(
      {
        db: deps.db,
        messageModel: deps.messageModel,
        runFacts,
        topicModel: deps.topicModel,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      },
      {
        agentConfig,
        agentSender,
        agentSlug,
        appContext,
        assistantAgentId,
        attachedFileIds,
        batchApprovalAnchorId,
        botContext,
        botSender,
        clientIds,
        continuationAssistantId: continuationAssistantId ?? params.reservedAssistantMessageId,
        conversationAgentId,
        createdThreadId,
        externalOrigin,
        cronJobId,
        webhookThread,
        openedByTopicId,
        extensions,
        files,
        hasMentionedAgents,
        isolatedVisitorUserId,
        modelOverride,
        operationTaskId,
        parentMessageId,
        persistedUserMessageId:
          suppressUserMessage &&
          !effectiveResume &&
          params.persistedUserMessageId === parentMessageId
            ? params.persistedUserMessageId
            : undefined,
        prompt,
        providerOverride,
        requestedDeviceId: requestedDeviceId ?? continuedDeviceId,
        requireDevice,
        reservedOperationId: params.reservedOperationId,
        resolvedAgentId,
        resume,
        reusedTopic: startingModel.topic,
        runFromHistory,
        selectedSkillIds,
        selectedToolIds,
        sentAt,
        shareGate,
        sourceDeviceId,
        steer,
        throwIfExecutionAborted,
        title,
        trigger,
        userMessage,
      },
    ),
  );
  assistantMessageRef.current = turn.assistantMessageId;
  const {
    canUseDevice,
    deviceAccessReason,
    isHeteroAgent,
    model,
    provider,
    requestTriggerMetadata,
    runAttachments,
    priorMessages,
    selfMessageIds,
    topicId,
  } = turn;

  // Shared context for the extracted execAgent pipeline stages
  // (`pipeline/*`). Built after the turn rows exist so every stage sees the
  // persisted anchors; `agentConfig` stays the same mutable object so stage
  // systemRole appends remain visible to `createOperation` below.

  const runContext: ExecRunContext = {
    agentConfig,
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
    autoSkillIds,
    botContext,
    botPlatformContext,
    canUseDevice,
    deviceAccessReason,
    disabledPluginIds,
    discordContext,
    isolatedVisitorUserId,
    model,
    parentMessageId,
    persistAgentId,
    prompt,
    provider,
    resolvedAgentId,
    runFacts,
    shareGate,
    topicEditingGroupId: turn.topicEditingGroupId,
    topicId,
    trigger,
    userMessageId: turn.userMessageId,
    // Exactly what the user row was persisted with, so every stage reads the
    // message the way a later turn reads it back from history.
    userMessageMetadata:
      turn.userMessageId || params.reservedAssistantMessageId
        ? turn.requestTriggerMetadata
        : undefined,
  };

  // Every caller that is not the plain composer (bots, group members,
  // sub-agents, evals, share visitors, …): only a plain send may answer before
  // its init or device dispatch
  // (`agent_deferred_hetero_dispatch`) has run.
  const hasOrchestration = !!(
    appContext?.agentSignal ||
    appContext?.groupId ||
    appContext?.isSubAgent ||
    botContext ||
    botPlatformContext ||
    continuationOperationId ||
    discordContext ||
    evalContext ||
    evalRuntime ||
    isolatedVisitorUserId ||
    params.reservedOperationId ||
    params.topicStartOwnerOperationId ||
    parentOperationId ||
    shareGate
  );

  if (isHeteroAgent) {
    // External harnesses do not execute this server builtin. Use the actual
    // dispatch decision (including a reused topic's model), not the agent default.
    if (webhookRouteGrant) {
      await updateAbortedAssistantMessage(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
      throw new Error(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
    }
    const heteroResult = await traceSendStage('hetero_dispatch', () =>
      dispatchHeteroAgent(
        {
          bindTopicWorkingDirectory: (p) =>
            bindTopicWorkingDirectory({ topicModel: deps.topicModel }, p),
          db: deps.db,
          getMarketService: (options) => deps.getMarketService(runFacts, options),
          includeShareVisitor: !!runContext.shareGate || !!deps.topicModel.includesShareVisitors,
          messageModel: deps.messageModel,
          resolveDeviceWorkspaceId: deps.resolveDeviceWorkspaceId,
          topicModel: deps.topicModel,
          userId: deps.userId,
          withholdGatewayToken: deps.withholdGatewayToken,
          workspaceId: deps.workspaceId,
        },
        runContext,
        {
          apiKeyId,
          builtinTools,
          callerContexts: additionalContexts,
          callerTools: functionTools,
          canManageAgent,
          effectiveRequestedDeviceId: turn.effectiveRequestedDeviceId,
          hasOrchestration,
          heteroType: turn.heteroType,
          heterogeneousProvider: turn.heterogeneousProvider,
          hooks,
          isPublicWorkspaceAgent,
          localDeviceId,
          maxSteps,
          memberDeviceOverride,
          oauthClientId,
          operationTaskId,
          // The hetero run settles its fee and frees its slot on `heteroFinish` under
          // this id, so both move to it as soon as the durable operation row exists.
          markTopicRunning: params.markTopicRunning,
          onOperationCreated: async (operationId) => {
            await bindRunSlot(runSlot, operationId);
            await bindRunFee(runFee, operationId);
            await onOperationCreated(operationId);
          },
          reservedOperationId: params.reservedOperationId,
          parentOperationId,
          pinnedHeterogeneousTopicModel: turn.pinnedHeterogeneousTopicModel,
          pinnedHeterogeneousTopicSources: turn.pinnedHeterogeneousTopicSources,
          requestTrigger: requestTriggerMetadata.trigger,
          requestedDeviceId: turn.requestedDeviceId,
          runAttachments,
          runtimePrompt,
          selfMessageIds:
            params.reservedAssistantMessageId && parentMessageId
              ? new Set([...selfMessageIds, parentMessageId])
              : selfMessageIds,
          topicStartOwnerOperationId: params.topicStartOwnerOperationId,
        },
      ),
    );
    // A returned dispatch is the run's from here: `heteroFinish` settles a
    // started run and a refused dispatch settles its error through the same
    // completion, so neither gives the fee or the slot back here. A dispatch that
    // throws leaves it unstarted, and `execAgent` releases both.
    runSlot.handedOff = true;
    runFee.handedOff = true;
    return heteroResult;
  }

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
  if (!shareGate && !exclusivePluginIds) {
    disabledPluginIds.push(
      ...getLegacyDisabledBuiltinSkillIds(uninstalledBuiltinIds, builtinOverrides),
    );
    disabledPluginIds.push(
      ...getLegacyDisabledBuiltinToolIds(uninstalledBuiltinIds, builtinOverrides),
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
        : (priorMessages as UIChatMessage[] | undefined),
      resumeParentMessage,
      selfMessageIds,
    },
  );

  // 15. Generate operation ID: op_{timestamp}_{agentId}_{topicId}_{random}
  const operationId =
    params.reservedOperationId ??
    continuationOperationId ??
    `op_${Date.now()}_${resolvedAgentId}_${topicId}_${nanoid(8)}`;
  await bindRunSlot(runSlot, operationId);
  await bindRunFee(runFee, operationId);

  // Stages 5–18 — the run's init: the tool surface, the message/context
  // assembly, and the human decision a resumed approval turns into the first
  // context. One call so the same work can later run in the step-0 worker
  // instead of on the send path.
  const initRequest = buildOperationInitRequest({
    additionalPluginIds,
    taskId: operationTaskId,
    agentSlug,
    approvalOwnerAssistantId,
    approvedToolEntries,
    attachedFileIds,
    disableLocalSystem,
    disableSelfFeedbackIntentTool: params.disableSelfFeedbackIntentTool,
    disableTools: params.disableTools,
    ephemeralUserMessage,
    evalAllowedTools: evalRuntime?.allowedTools,
    evalConnectorSnapshots: evalRuntime?.connectorSnapshots,
    evalMemory: evalRuntime?.memory,
    exclusivePluginIds,
    existingMessageIds,
    files,
    functionTools,
    globalMemoryEnabled,
    hasMentionedAgents,
    isFixedDeviceTarget: turn.isFixedDeviceTarget,
    localDeviceId,
    requireDevice,
    mentionedAgents,
    parentMessageId,
    prompt,
    requestedTopicId: appContext?.topicId ?? undefined,
    requestTrigger: requestTriggerMetadata.trigger,
    requestedDeviceId: turn.requestedDeviceId,
    resumeApproval,
    resumeApprovalPlugin,
    resumeApprovals,
    resume,
    resumeFromHistory: runFromHistory,
    resumeToolResult: resolvedToolResult,
    runAttachments,
    selectedSkillIds,
    selectedToolIds,
    topicBoundDeviceId: turn.topicBoundDeviceId,
    viewedGoal: appContext?.viewedGoal,
  });

  // A plain chat send returns here and leaves the init to the step-0 worker.
  const deferInit = shouldDeferOperationInit({
    autoStart,
    hasOrchestration,
    queueRuntimeEnabled: appEnv.enableQueueAgentRuntime === true,
    request: initRequest,
    trigger,
  });
  const init: StartOperationInit = deferInit
    ? { pendingRequest: toPersistedInitRequest(initRequest) }
    : await traceSendStage('operation_init', () =>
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
          initRequest,
          operationId,
        ),
      );

  // Claim the child slot on the supervisor's runningOperation marker LAST,
  // immediately before startup. The marker vanishes when the supervisor is
  // cancelled or settled, so every awaited preparation step above widens the
  // claim→start race window — an orphaned child would start against a
  // marker that no longer lists it. Claiming here keeps the window minimal;
  // a failed claim only wastes the preparation reads (its lone write — the
  // topic cwd pin — is additive and idempotent).
  if (params.topicStartOwnerOperationId) {
    const attached = await deps.topicModel.appendRunningOperationChild(
      topicId,
      params.topicStartOwnerOperationId,
      {
        assistantMessageId: turn.assistantMessageId,
        operationId,
        orchestrationRole: appContext?.orchestrationRole,
        scope: appContext?.scope ?? undefined,
        threadId: appContext?.threadId ?? undefined,
      },
    );
    if (!attached) {
      const errorMessage = 'Group supervisor finished before this member could start.';
      await updateAbortedAssistantMessage(errorMessage);
      return {
        agentId: resolvedAgentId,
        assistantMessageId: turn.assistantMessageId,
        autoStarted: false,
        createdAt: new Date().toISOString(),
        error: errorMessage,
        message: errorMessage,
        operationId,
        status: 'error',
        success: false,
        timestamp: new Date().toISOString(),
        topicId,
        userMessageId: turn.userMessageId ?? parentMessageId ?? '',
      };
    }
  }

  // 19. Create the operation via AgentRuntimeService, persist the reconnect
  // marker, and mint the gateway token (see `pipeline/startOperation`).
  const started = await traceSendStage('start_operation', () =>
    startOperation(
      {
        agentRuntimeService: deps.agentRuntimeService,
        messageModel: deps.messageModel,
        retirePendingApprovalOperation: deps.retirePendingApprovalOperation,
        topicModel: deps.topicModel,
        userId: deps.userId,
        withholdGatewayToken: deps.withholdGatewayToken,
        workspaceId: deps.workspaceId,
      },
      runContext,
      {
        acceptsArtboardWorks: params.acceptsArtboardWorks,
        acceptsFileWorks: params.acceptsFileWorks,
        acceptsImageToolErrorCard: params.acceptsImageToolErrorCard,
        acceptsMemberRuntimeEnd: params.acceptsMemberRuntimeEnd,
        apiKeyId,
        oauthClientId,
        approvalClaim,
        approvalSourceOperationId,
        approvalSourceToolMessageIds,
        autoSkillIds,
        autoStart,
        onOperationCreated,
        markTopicRunning: params.markTopicRunning,
        // From here the run's completion releases the slot and settles the
        // fee; a run that never started (failed, or created without
        // auto-start) gives both back.
        onScheduled: () => {
          runSlot.handedOff = true;
          runFee.handedOff = true;
        },
        botContext,
        botPlatformContext,
        clientIp,
        disabledPluginIds,
        discordContext,
        enableExpertise,
        additionalContexts,
        evalContext,
        evalRuntime,
        runtimePrompt,
        toolChoice,
        hooks,
        init,
        initialLlmCalls,
        initialStepCount,
        maxSteps,
        operationId,
        operationTaskId,
        timeLimitMs,
        parentOperationId,
        providedApprovalResolutionRequestId,
        queueRetries,
        queueRetryDelay,
        reservedOperation: !!params.reservedOperationId,
        shareGrantChatConfig: requestedShareGate ? shareGrantChatConfig : undefined,
        signal,
        stream,
        clientProtocol: params.clientProtocol,
        includeFinalState: params.includeFinalState,
        llmExecutor: params.llmExecutor,
        topicStartOwnerOperationId: params.topicStartOwnerOperationId,
        updateAbortedAssistantMessage,
        userAgent,
        userInterventionConfig,
        userTimezone,
        webhookRouteGrant,
      },
    ),
  );
  return started;
};
