import {
  type AgentState,
  getCompressionThresholdFor,
  isLastLlmCall,
  resolveRunRootAgentId,
  type SandboxContextSnapshot,
} from '@lobechat/agent-runtime';
import { planAttachmentPreviews } from '@lobechat/context-engine';
import type { FrozenModelFacts } from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';

import { loadModels } from '@/business/client/model-bank/loadModels';
import {
  buildServerCallLlmContext,
  type ServerCallLlmContextBuildResult,
} from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';
import {
  resolveServerCallLlmTooling,
  type ServerCallLlmTooling,
} from '@/server/modules/AgentRuntime/adapters/serverCallLlmTooling';
import type { RuntimePromptContext } from '@/server/modules/AgentRuntime/context';
import { createServerModelParamsProviders } from '@/server/modules/Mecha/ModelParams/providers';
import { resolveContextWindowTokens } from '@/server/services/agentRuntime/AgentRuntimeService/contextWindow';
import { bindActivatedDevice } from '@/server/services/agentRuntime/AgentRuntimeService/executeStep/deviceBinding';
import {
  applyOperationInitSlots,
  buildPreInitState,
} from '@/server/services/agentRuntime/AgentRuntimeService/operationInitSlots';
import { computeDeviceContext } from '@/server/services/agentRuntime/AgentRuntimeService/runtimeFactory';
import type { ExecAgentTurnDeps } from '@/server/services/aiAgent/pipeline/execTurn';
import { resolveOperationInitSlots } from '@/server/services/aiAgent/pipeline/operationInitSlots';
import {
  buildOperationParams,
  type InheritedOperationFacts,
} from '@/server/services/aiAgent/pipeline/operationParams';
import { loadResumeParentMessage } from '@/server/services/aiAgent/pipeline/resumeParent';
import {
  buildRunContext,
  prepareRunInit,
  type RunAgent,
  type RunTurn,
} from '@/server/services/aiAgent/pipeline/runInit';
import type { RunFacts } from '@/server/services/aiAgent/runFacts';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import type { ContextSnapshotStore } from '@/server/services/contextReplay';
import { timePart } from '@/server/utils/workTimings';

import { hydrateConversation, storedMessages } from './conversation';

export interface RunSource {
  agent: RunAgent;
  deps: ExecAgentTurnDeps;
  inherited?: Omit<InheritedOperationFacts, 'userId' | 'workspaceId'>;
  operationId: string;
  operationTaskId?: string;
  params: InternalExecAgentParams;
  /** The agent the whole run tree is charged to. Only a child has another than its own. */
  rootAgentId?: string;
  runFacts: RunFacts;
  throwIfExecutionAborted: (stage: string) => Promise<void>;
  turn: RunTurn;
}

export interface CollectedRun {
  /** Whether the messages of the first request are built here. The Go engine does it otherwise. */
  assembled: boolean;
  built: ServerCallLlmContextBuildResult;
  /** Facts of the model an alias or Auto stands for. */
  executionFacts?: FrozenModelFacts;
  /** What the request told of the sandbox, if it told anything. */
  sandbox?: SandboxContextSnapshot;
  /** What the previous engine would start its first step with. */
  state: AgentState;
  /** See `storedMessages`. */
  stored?: Awaited<ReturnType<typeof storedMessages>>;
  tooling: ServerCallLlmTooling;
}

/**
 * The state the previous engine would create this operation with. `readMessages`
 * is how that run comes to its conversation.
 */
export async function buildRunState(
  source: RunSource,
  readMessages: typeof hydrateConversation = hydrateConversation,
): Promise<AgentState> {
  const { agent, deps, operationId, operationTaskId, params, runFacts, turn } = source;
  const { shareGate } = agent;
  const runContext = { ...buildRunContext(params, agent, turn, runFacts), runByGo: true };
  // A repeated answer leaves out the one it replaces, which its anchor decides.
  const resumeParentMessage = params.resume
    ? await loadResumeParentMessage({ messageModel: deps.messageModel }, params)
    : undefined;
  const init = await timePart('runInit', () =>
    prepareRunInit(deps, {
      agent,
      approval: resumeParentMessage && { approvedToolEntries: [], resumeParentMessage },
      operationTaskId,
      params,
      runContext,
      runFacts,
      throwIfExecutionAborted: source.throwIfExecutionAborted,
      turn,
    }),
  );
  const found = await init.run(operationId);
  const slots = await timePart('initSlots', () => resolveOperationInitSlots(found));

  const inherited = {
    artboardWorksAccepted: params.acceptsArtboardWorks,
    fileWorksAccepted: params.acceptsFileWorks,
    imageToolErrorCardAccepted: params.acceptsImageToolErrorCard,
    llmExecutor: params.llmExecutor,
    ...source.inherited,
  };
  const operation = buildOperationParams(
    runContext,
    {
      additionalContexts: params.additionalContexts,
      apiKeyId: params.apiKeyId,
      autoSkillIds: agent.autoSkillIds,
      botContext: params.botContext,
      botPlatformContext: params.botPlatformContext,
      clientIp: params.clientIp,
      clientProtocol: params.clientProtocol,
      disabledPluginIds: agent.disabledPluginIds,
      discordContext: params.discordContext,
      enableExpertise: init.enableExpertise,
      evalContext: params.evalContext,
      evalRuntime: params.evalRuntime,
      includeFinalState: params.includeFinalState,
      initialLlmCalls: params.initialLlmCalls,
      initialStepCount: params.initialStepCount,
      maxLlmCalls: params.maxLlmCalls,
      maxSteps: params.maxSteps,
      oauthClientId: params.oauthClientId,
      operationId,
      operationTaskId,
      parentOperationId: params.parentOperationId,
      runtimePrompt: params.runtimePrompt,
      shareGrantChatConfig: shareGate ? agent.shareGrantChatConfig : undefined,
      stream: params.stream,
      timeLimitMs: params.timeLimitMs,
      toolChoice: params.toolChoice,
      userAgent: params.userAgent,
      // Nobody answers a run that names no mode, except a visitor in front of it.
      userInterventionConfig: params.userInterventionConfig ?? {
        approvalMode: shareGate ? 'manual' : 'headless',
      },
      userTimezone: init.userTimezone,
    },
    slots,
    { ...inherited, userId: deps.userId, workspaceId: deps.workspaceId },
  );

  const state = applyOperationInitSlots(
    buildPreInitState(operation, {
      ...inherited,
      rootAgentId: params.parentOperationId ? source.rootAgentId : operation.appContext?.agentId,
    }),
    slots,
  ) as AgentState;
  await timePart('conversation', () => readMessages(deps, state));
  await timePart('activatedDevice', () =>
    bindActivatedDevice(
      {
        computeDeviceContext: (current: AgentState, messages?: UIChatMessage[]) =>
          computeDeviceContext({ messageModel: deps.messageModel }, current, messages),
      },
      state,
    ),
  );
  return state;
}

/** Older attachments the first request shows as previews, so that it fits. */
const attachmentPreviews = async (state: AgentState, tools: ServerCallLlmTooling['tools']) => {
  const window = await resolveContextWindowTokens(state.modelRuntimeConfig);
  const threshold = getCompressionThresholdFor(
    {
      enabled: state.world?.agent?.chatConfig?.enableContextCompression ?? true,
      maxWindowToken: window ?? undefined,
    },
    state.messages,
  );
  const { previewFileIds } = planAttachmentPreviews({
    messages: state.messages as UIChatMessage[],
    threshold,
    tools,
  });
  return [...previewFileIds];
};

/**
 * Assembles the first request of a run the way the previous engine's first step does. Without
 * `assemble` it stops at what that is made from, which is the same.
 */
export async function collectContext(
  { db, messageModel, workspaceId }: Pick<ExecAgentTurnDeps, 'db' | 'messageModel' | 'workspaceId'>,
  state: AgentState,
  snapshotStore: ContextSnapshotStore,
  { assemble = true }: { assemble?: boolean } = {},
): Promise<CollectedRun> {
  const { modelRuntimeConfig, origin, plan, principal } = state;
  const { model, provider } = modelRuntimeConfig ?? {};
  if (!model || !provider) throw new Error('A run needs a model');
  const stepIndex = state.stepCount ?? 0;
  const tooling = resolveServerCallLlmTooling({ operationId: state.operationId, stepIndex }, state);
  // A run that may call the model once has to answer with that call. What is
  // returned stays as it is, because the engine applies the limit by itself.
  const finishing = isLastLlmCall(state);
  const asking = finishing ? { ...state, forceFinish: true } : state;
  const offered = finishing
    ? resolveServerCallLlmTooling({ operationId: state.operationId, stepIndex }, asking)
    : tooling;
  const previews = assemble
    ? await timePart('attachmentPreviews', () =>
        attachmentPreviews(state, finishing ? undefined : state.operationToolSet?.tools),
      )
    : [];
  const invocationId = origin?.assistantMessageId;
  let sandbox: SandboxContextSnapshot | undefined;

  const built = await timePart('firstRequest', () =>
    buildServerCallLlmContext({
      assemble,
      contextReplay: invocationId ? { invocationId } : undefined,
      ctx: {
        agentShareVisitor: principal?.actor?.shareVisitor,
        billingAgentId: resolveRunRootAgentId(origin),
        bindSandboxContext: (snapshot) => {
          sandbox = snapshot;
        },
        botContext: principal?.actor?.bot,
        messageModel,
        modelRuntimeConfig,
        operationId: state.operationId,
        serverDB: db,
        stepIndex,
        stream: plan?.stream,
        topicId: origin?.topicId,
        userId: origin?.userId,
        workspaceId,
      } as RuntimePromptContext,
      llmPayload: {
        ...(previews.length > 0 && { attachmentPreviewFileIds: previews }),
        messages: state.messages,
        model,
        provider,
        tools: offered.tools,
      } as Parameters<typeof buildServerCallLlmContext>[0]['llmPayload'],
      model,
      provider,
      snapshotStore,
      state: asking,
      tooling: offered,
    }),
  );
  const { executionModel } = built;
  const executionFacts = executionModel && {
    // Every card of the model, because the previous engine looks this one up in
    // all of them. The user's own settings are for the model they selected.
    cards: createServerModelParamsProviders({ builtinModels: await loadModels() })
      .listModelCards()
      .filter((card) => [card.id, card.deploymentName].includes(executionModel)),
    model: executionModel,
    provider,
  };
  const stored =
    origin?.userId &&
    (await timePart('storedMessages', () =>
      storedMessages({ db, messageModel, userId: origin.userId! }, state),
    ));
  return {
    assembled: assemble,
    built,
    executionFacts: executionFacts || undefined,
    sandbox,
    state,
    stored: stored || undefined,
    tooling,
  };
}
