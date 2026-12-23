import { AgentRuntime } from '@lobechat/agent-runtime';
import { ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import { TaskIdentifier } from '@lobechat/builtin-tool-task';
import { ChannelIdentifier } from '@lobechat/const';
import {
  buildExpertiseContextSnapshot,
  type OperationSkillSet,
  type OperationToolSet,
} from '@lobechat/context-engine';
import { type ChatStreamPayload, getModelPropertyWithFallback } from '@lobechat/model-runtime';
import type { AgentShareVisitorContext, RuntimeInitialContext } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { ExpertiseModel } from '@/database/models/expertise';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import type { Material, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { buildServerCallLlmContext } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';
import { resolveServerCallLlmTooling } from '@/server/modules/AgentRuntime/adapters/serverCallLlmTooling';
import { resolveStepMaxTokens } from '@/server/modules/AgentRuntime/adapters/stepOutputCap';
import type { RuntimePromptContext } from '@/server/modules/AgentRuntime/context';
import { redisService } from '@/server/services/redis';

import { buildArtboardCommentsPrompt } from '../aiAgent/pipeline/artboardContext';
import { operationMediaCapabilities } from '../aiAgent/pipeline/operationInitSlots';
import {
  buildCoordinatorHandoffContext,
  buildRunProjectContextPrompt,
} from '../aiAgent/pipeline/projectContext';
import type { RunSettings } from '../aiAgent/pipeline/runSettings';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import {
  resolveModelContext,
  startModelMetadataRead,
} from '../aiAgent/pipeline/toolDiscovery/modelFacts';
import { buildViewedGoalOverview } from '../aiAgent/pipeline/viewedGoalContext';
import { buildViewedTaskContextPrompt } from '../aiAgent/pipeline/viewedTaskContext';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { previewedFiles } from './compactionPolicy';
import { bindDocumentReads } from './documentReads';
import type { FrozenContext, PromptDevice } from './frozenContext';
import { projectMessages } from './historyMessages';
import { fileUrls, flattenHistory, readHistoryRows } from './historyRows';
import { interventionFor } from './intervention';
import type { PlanDeps, PlanInput, PlanTurn } from './plan';
import { bindAnchor, historicalAnchors } from './toolAnchors';
import { toolVariables } from './toolVariables';

interface PromptInput {
  deps: PlanDeps;
  device?: PromptDevice;
  discovery?: ToolDiscoveryResult;
  eligible?: ToolDefinition[];
  input: PlanInput;
  mentionedAgents?: RuntimeInitialContext['mentionedAgents'];
  params: InternalExecAgentParams;
  settings: RunSettings;
  skills?: OperationSkillSet;
  tools: ToolDefinition[];
  turn: PlanTurn;
  workingDirectory?: string;
  workspace?: Material[];
}

/** The same filtered manifests drive the model catalogue, prompt instructions
 * and execution. An ungranted sibling API must not enter the prompt via a
 * complete manifest, even when it shares a namespace with an allowed one. */
function operationToolSet({ tools, eligible = tools, discovery }: PromptInput): OperationToolSet {
  const result: OperationToolSet = {
    enabledToolIds: [],
    manifestMap: {},
    sourceMap: {},
    tools: [],
  };
  if (!discovery) return result;
  const enabled = new Set(tools.map((t) => t.namespace));
  const available = new Set(eligible.map((t) => t.namespace));
  const names = new Set(tools.map((t) => t.name));
  result.enabledToolIds = [
    ...new Set([...(discovery.toolsResult.enabledToolIds ?? []), ...enabled]),
  ].filter((id) => enabled.has(id));
  result.tools = (discovery.tools ?? []).filter((t) => names.has(t.function.name));
  for (const [identifier, manifest] of Object.entries(discovery.toolManifestMap)) {
    if (!available.has(identifier) || manifest.identifier !== identifier) continue;
    result.manifestMap[identifier] = manifest;
    result.sourceMap[identifier] = discovery.toolSourceMap[identifier];
  }
  return result;
}

export function visitor({
  shareGate,
}: InternalExecAgentParams): AgentShareVisitorContext | undefined {
  if (!shareGate) return;
  return {
    agentId: shareGate.agentId,
    allowReadMemory: shareGate.shareConfig.allowReadMemory,
    canUseDevice: false,
    knowledgeBaseIds: [],
    shareId: shareGate.shareId,
    skillGrants: shareGate.shareConfig.skillGrants,
    toolGrants: shareGate.shareConfig.toolGrants,
    visitorUserId: shareGate.visitorUserId,
  };
}

async function pageContext(
  { deps, input, params, turn, mentionedAgents }: PromptInput,
  enabled: string[],
): Promise<RuntimeInitialContext | undefined> {
  if (params.shareGate || params.exclusivePluginIds) return;
  const { appContext } = params;
  const { resolvedAgentId } = input;
  const documentId = appContext?.scope !== 'page' ? appContext?.documentId : undefined;
  const channel = enabled.includes(ChannelIdentifier);
  const [row, taskManagerPrompt, goalOverview, projectOverview, artboardComments] =
    await Promise.all([
      documentId
        ? deps.agentDocumentsService.findRowByDocumentId(resolvedAgentId, documentId)
        : undefined,
      buildViewedTaskContextPrompt(deps, appContext, input.operationTaskId),
      buildViewedGoalOverview(deps, appContext),
      turn.projectId
        ? buildRunProjectContextPrompt(deps, turn.projectId, resolvedAgentId, {
            channelMessaging: channel,
            coordinationRules: enabled.includes(TaskIdentifier),
          })
        : channel
          ? buildCoordinatorHandoffContext(deps, resolvedAgentId, params.shareGate)
          : undefined,
      enabled.includes(ArtboardIdentifier)
        ? buildArtboardCommentsPrompt(deps, turn.topicId)
        : undefined,
    ]);
  const projectPrompt = [projectOverview, artboardComments].filter(Boolean).join('\n\n');
  return {
    ...(documentId &&
      row && {
        activeTopicDocument: { documentId, agentDocumentId: row.id, title: row.title ?? undefined },
      }),
    ...(taskManagerPrompt && { taskManager: { contextPrompt: taskManagerPrompt } }),
    ...(goalOverview && { goalOverview }),
    ...(projectPrompt && { projectContext: { contextPrompt: projectPrompt } }),
    ...(mentionedAgents?.length && { mentionedAgents }),
  };
}

async function readPromptHistory({ deps, params, input, turn }: PromptInput) {
  if (turn.history) return turn.history.rows;
  const { db, userId, workspaceId, messageModel } = deps;
  const { topicId } = turn;
  // A delayed or repeated send answers a row that already exists.
  const userMessageId = turn.userMessageId ?? params.parentMessageId;
  if (!userMessageId) return [];
  const config = input.agentConfig.chatConfig;
  const rows = await readHistoryRows(
    {
      db,
      row: {
        topicId,
        userId,
        workspaceId: workspaceId ?? null,
        threadId: params.appContext?.threadId,
        appContext: { sourceMessageId: userMessageId },
      },
      state: {
        branchId: userMessageId,
        historyCount: config?.enableHistoryCount ? (config.historyCount ?? undefined) : undefined,
      },
    },
    {
      messageModel,
      prior: turn.priorMessages,
      resolveUrl: fileUrls(db, userId, workspaceId),
    },
  );
  if (!params.ephemeralUserMessage) return rows;
  // This instruction drives the turn but never becomes a message.
  const now = Date.now();
  return [
    ...rows,
    {
      content: params.ephemeralUserMessage,
      createdAt: now,
      id: `${turn.assistantMessageId}-instruction`,
      role: 'user' as const,
      updatedAt: now,
    },
  ];
}

/** One complete legacy context build at admission. Only the resulting prompt
 * projection is frozen. The runtime state, credentials, manifests, and host
 * readers stay in this stack frame and never cross the worker boundary. */
export async function buildPrompt(input: PromptInput) {
  const {
    deps,
    params,
    device,
    input: run,
    turn,
    settings,
    discovery,
    tools,
    skills,
    workspace,
    workingDirectory,
  } = input;
  const { model, provider, topicId } = turn;
  const { db, userId, workspaceId } = deps;
  const restricted = !!params.exclusivePluginIds;
  const operationId = turn.assistantMessageId;
  const toolSet = operationToolSet(input);
  const agentShareVisitor = visitor(params);
  const [rows, initialContext, persona, expertise] = await Promise.all([
    readPromptHistory(input),
    pageContext(input, toolSet.enabledToolIds),
    !restricted &&
    settings.globalMemoryEnabled &&
    (!params.shareGate || agentShareVisitor?.allowReadMemory)
      ? new UserPersonaModel(db, userId).getLatestPersonaDocument().catch(() => undefined)
      : undefined,
    !restricted && !params.shareGate && settings.enableExpertise
      ? buildExpertiseContextSnapshot(
          new ExpertiseModel(db, userId, workspaceId),
          params.appContext?.agentSignal?.agentId ?? run.resolvedAgentId,
        ).catch(() => undefined)
      : undefined,
  ]);
  const messages = flattenHistory(rows);
  // Before anything decides what may be read, so a later change is noticed.
  const documentReads = await bindDocumentReads(db, messages);
  const anchors = discovery
    ? await historicalAnchors(rows, tools, discovery, turn, (text) =>
        toolVariables({ ...input, agentShareVisitor, discovery, restricted }, text),
      )
    : [];
  if (anchors.length) {
    const anchored = new Set(anchors.flatMap((anchor) => anchor.names));
    const initial = new Set(tools.filter((t) => !anchored.has(t.name)).map((t) => t.namespace));
    toolSet.enabledToolIds = toolSet.enabledToolIds.filter((id) => initial.has(id));
    toolSet.tools = toolSet.tools.filter((t) => !anchored.has(t.function.name));
  }
  const agent = run.agentConfig;
  const metadataDeps = { ...deps, getMarketService: () => deps.getMarketService(run.runFacts) };
  const channel = discovery?.modelFacts
    ? discovery
    : await resolveModelContext(
        metadataDeps,
        { agentConfig: agent, model, provider, topicId },
        await loadModels(),
        startModelMetadataRead(metadataDeps, model, provider),
      );
  const { modelFacts, modelMediaCapabilities, searchDecision } = channel;
  const ctx: RuntimePromptContext = {
    senderTopic: deps.senderTopic,
    agentShareVisitor,
    botContext: params.botContext,
    operationId,
    serverDB: db,
    messageModel: deps.messageModel,
    // The list of todos comes and goes with each request, so it stays out of
    // the part that every request of this turn repeats (see `todoReminder`).
    stepIndex: 1,
    topicId,
    userId: restricted ? undefined : userId,
    workspaceId,
    modelRuntimeConfig: modelFacts
      ? { model, provider, modelFacts, mediaCapabilities: modelMediaCapabilities }
      : undefined,
  };
  const state = AgentRuntime.createInitialState({
    operationId,
    messages,
    ...(initialContext && { initialContext: { phase: 'user_input', initialContext } }),
    operationToolSet: toolSet,
    userInterventionConfig: interventionFor(params),
    plan: { skills, execution: discovery?.executionPlan, workingDirectory },
    binding:
      device || workingDirectory
        ? {
            device: {
              id: device?.id,
              systemInfo: { ...device?.systemInfo, ...(workingDirectory && { workingDirectory }) },
            },
          }
        : undefined,
    origin: {
      agentId: restricted ? undefined : run.resolvedAgentId,
      assistantMessageId: turn.assistantMessageId,
      sourceMessageId: turn.userMessageId ?? params.parentMessageId,
      topicId,
      threadId: params.appContext?.threadId ?? undefined,
      editingAgentId: params.appContext?.editingAgentId,
      editingGroupId: params.appContext?.editingGroupId,
      groupId: params.appContext?.groupId ?? undefined,
      projectId: turn.projectId,
      taskId: run.operationTaskId,
      trigger: turn.requestTriggerMetadata.trigger,
      userId,
      workspaceId,
      lineage: params.appContext?.isSubAgent ? { isSubAgent: true } : undefined,
    },
    world: {
      agent: restricted ? { systemRole: agent.systemRole, chatConfig: agent.chatConfig } : agent,
      group: discovery?.operationAgentGroup,
      disabledPluginIds: run.disabledPluginIds,
      channel: { botPlatform: params.botPlatformContext, discord: params.discordContext },
      connectorOwnershipNote: discovery?.connectorOwnershipNote,
      enableExpertise: settings.enableExpertise,
      expertise,
      projectInstructions: workspace?.map((item) => ({
        content: item.text,
        path: item.id,
        source: item.origin.slice('device:'.length),
      })),
      searchDecision,
      userTimezone: settings.userTimezone,
      userMemory: persona?.persona
        ? {
            fetchedAt: Date.now(),
            memories: {
              contexts: [],
              preferences: [],
              persona: { narrative: persona.persona, tagline: persona.tagline },
            },
          }
        : undefined,
    },
  });
  const tooling = resolveServerCallLlmTooling(
    ctx,
    state,
    tools.map((t) => t.name),
  );
  const compression = {
    enabled: agent.chatConfig?.enableContextCompression ?? true,
    maxWindowToken: await getModelPropertyWithFallback<number | undefined>(
      model,
      'contextWindowTokens',
      provider,
    ),
  };
  const previewFileIds = previewedFiles(
    compression,
    messages,
    tooling.tools,
    turn.history?.previewFileIds,
  );
  const assemble = () =>
    buildServerCallLlmContext({
      ctx,
      state,
      tooling,
      model,
      provider,
      llmPayload: {
        messages,
        model,
        provider,
        tools: tooling.tools ?? [],
        isFirstMessage: true,
        ...(previewFileIds.length > 0 && { attachmentPreviewFileIds: previewFileIds }),
      },
      contextReplay: restricted ? undefined : { invocationId: operationId },
    });
  // An admission, or a changed instruction source, starts from current facts. A
  // snapshot left by an admission that failed must not be repeated.
  if (!turn.keepContext) await redisService.contextReplay.discard(userId, operationId);
  let result = await assemble();
  // Keep what this prompt injected, so the next turn repeats it in place
  // instead of moving it and losing the cached prefix. The first one wins.
  const snapshot = result.contextReplaySnapshot;
  if (snapshot) {
    const winner = await redisService.contextReplay.commit(userId, snapshot, operationId);
    if (!isEqual(winner, { ...snapshot, createdBy: winner.createdBy })) result = await assemble();
  }
  const stepMaxTokens = resolveStepMaxTokens({
    cards: modelFacts?.cards,
    model,
    provider,
  });
  const { materials, messages: history } = projectMessages(
    result.processedMessages,
    result.sourceMessageIds,
    rows,
    turn.receiver,
  );
  const context: FrozenContext = {
    anchors: anchors.map((anchor) => bindAnchor(anchor, history)),
    compression,
    device,
    instructions: params.instructions,
    workingDirectory,
    mediaCapabilities: operationMediaCapabilities(modelMediaCapabilities ?? {}),
    replayReasoning: result.shouldReplayAssistantReasoning,
    modelParameters: {
      ...(result.resolvedExtendParams as Partial<ChatStreamPayload>),
      ...(stepMaxTokens && { max_tokens: stepMaxTokens }),
      ...(typeof result.preserveThinkingForPayload === 'boolean' && {
        preserveThinking: result.preserveThinkingForPayload,
      }),
      ...(typeof result.stream === 'boolean' && { stream: result.stream }),
    },
  };
  return {
    documentReads,
    contextJson: JSON.stringify(context),
    history: {
      messages: history,
      rows,
      ...(turn.history?.covered && { covered: turn.history.covered }),
      ...(previewFileIds.length > 0 && { previewFileIds }),
    },
    materials,
  };
}
