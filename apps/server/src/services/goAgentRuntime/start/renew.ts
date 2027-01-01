import type { AgentRunLlmExecutor } from '@lobechat/agent-runtime';
import type { Plan } from '@lobechat/proto/agent-runtime/signal';
import { agentShareFileAccessScope, ordinaryFileAccessScope } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { resolveRunAttachments } from '@/server/services/aiAgent/pipeline/runAttachments';
import { resolveRunAgent, type RunTurn } from '@/server/services/aiAgent/pipeline/runInit';
import { resolveTurnTarget } from '@/server/services/aiAgent/pipeline/turnSetup';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { redisService } from '@/server/services/redis';

import type { HostOperation } from '../host/operation';
import { askOf, openAsk, type TurnAsk, turnDeps, updateAsk } from './ask';
import { buildRunState, collectContext, type RunSource } from './collect';
import { continueConversation, type Overheard } from './conversation';
import { followUpSettingsOf, noteFollowUpSettings } from './followUpSettings';
import { acceptedTurn, storedHooks } from './launch';
import { buildPlan } from './request';
import { nothingAdded } from './snapshots';

/** The request of the run the previous engine would start for a decision. */
export type RenewalParams = Partial<InternalExecAgentParams>;

export interface Renewal {
  /** To be called once the turn goes on with the plan. */
  keep: () => Promise<void>;
  plan: Plan;
}

const never = async () => {};

/**
 * The run the previous engine would start. It takes over the device and what the
 * client can show from the run that asked, and a child its place as well. The
 * agent, the tools and the model of the topic are read as they are now, and
 * what the first request chose for itself is gone.
 */
async function renewedSource(
  db: LobeChatDatabase,
  operation: HostOperation,
  ask: TurnAsk,
  request: RenewalParams,
): Promise<RunSource> {
  const { chosen, includesVisitors, inherited, params: first, visitor } = ask;
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const deps = await turnDeps(db, operation, includesVisitors);
  const isChild = !!first.parentOperationId;
  const params: InternalExecAgentParams = {
    ...request,
    acceptsArtboardWorks: request.acceptsArtboardWorks ?? first.acceptsArtboardWorks,
    acceptsFileWorks: request.acceptsFileWorks ?? first.acceptsFileWorks,
    acceptsImageToolErrorCard: request.acceptsImageToolErrorCard ?? first.acceptsImageToolErrorCard,
    // The caller of an API run may replace them at any time, also when a person answered elsewhere.
    additionalContexts:
      request.additionalContexts ??
      (first.additionalContexts && ((await redisService.agentRunContext.get(operation.id)) ?? [])),
    agentId: first.agentId ?? operation.agentId ?? undefined,
    appContext: {
      ...request.appContext,
      ...(isChild && first.appContext),
      threadId: operation.threadId ?? undefined,
      topicId: operation.topicId,
    } as InternalExecAgentParams['appContext'],
    llmExecutor:
      request.llmExecutor ??
      (acceptedTurn(operation)?.followUpSettings?.llmExecutor as AgentRunLlmExecutor | undefined),
    model: request.model ?? chosen?.model,
    prompt: request.prompt ?? '',
    provider: request.provider ?? chosen?.provider,
    resume: true,
    ...(isChild && {
      maxLlmCalls: request.maxLlmCalls ?? first.maxLlmCalls,
      maxSteps: request.maxSteps ?? first.maxSteps,
      parentOperationId: first.parentOperationId,
    }),
  };

  const runFacts = createRunFacts({ db, userId, workspaceId });
  const agent = await resolveRunAgent(deps, params, {
    runFacts,
    throwIfExecutionAborted: never,
    visitor,
  });
  const { appContext, botContext } = params;
  const { shareGate } = agent;
  params.shareGate = shareGate;
  const device = acceptedTurn(operation)?.followUpSettings?.deviceId;
  const target = await resolveTurnTarget(
    { ...deps, runFacts },
    {
      agentConfig: agent.agentConfig,
      appContext,
      assistantAgentId: agent.assistantAgentId,
      botContext,
      conversationAgentId: agent.conversationAgentId,
      modelOverride: params.model,
      operationTaskId: operation.taskId ?? undefined,
      prompt: params.prompt,
      providerOverride: params.provider,
      requestedDeviceId: params.deviceId ?? (shareGate ? undefined : device),
      requireDevice: params.requireDevice,
      resolvedAgentId: agent.resolvedAgentId,
      resume: true,
      runFromHistory: true,
      shareGate,
      throwIfExecutionAborted: never,
      trigger: params.trigger,
    },
  );
  const runAttachments = await resolveRunAttachments(
    { ...deps, runFacts },
    {
      attachedFileIds: params.fileIds,
      fileAccessScope: shareGate ? agentShareFileAccessScope(shareGate) : ordinaryFileAccessScope,
      files: params.files,
      throwIfAborted: never,
    },
  );
  const { editingGroupId } = operation.appContext ?? {};

  return {
    agent,
    deps,
    inherited: {
      ...inherited,
      ...(typeof editingGroupId === 'string' && editingGroupId && { editingGroupId }),
    },
    operationId: operation.id,
    operationTaskId: operation.taskId ?? undefined,
    params,
    rootAgentId: ask.rootAgentId,
    runFacts,
    throwIfExecutionAborted: never,
    turn: {
      ...target,
      assistantMessageId: ask.turn.assistantMessageId,
      requestTriggerMetadata: {
        trigger: params.trigger,
      } as RunTurn['requestTriggerMetadata'],
      runAttachments,
      selfMessageIds: new Set(),
    },
  };
}

/** Works out again what the turn goes on with. Nothing of the turn changes yet. */
export async function renew(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  operation: HostOperation,
  request: RenewalParams,
): Promise<Renewal> {
  const sealed = acceptedTurn(operation)?.ask;
  if (!sealed) throw new Error('The turn does not say what was asked');
  const ask = await openAsk(deployment, operation.id, sealed);
  const source = await renewedSource(db, operation, ask, request);
  let overheard: Overheard[] = [];
  const state = await buildRunState(source, async (deps, state) => {
    const read = await continueConversation(deps, state);
    if (read.messages.length > 0) state.messages = read.messages;
    overheard = read.overheard;
  });
  const run = await collectContext(source.deps, state, nothingAdded);
  const plan = await buildPlan({
    db,
    deployment,
    hookTypes: storedHooks(operation),
    overheard,
    run,
  });
  const deviceId = state.binding?.device?.id;
  return {
    keep: async () => {
      await noteFollowUpSettings(db, operation.id, {
        ...followUpSettingsOf(source.params, !!source.agent.shareGate),
        ...(deviceId && { deviceId }),
      });
      const { turn, ...next } = askOf(source);
      await updateAsk(db, deployment, operation.id, ({ chosen }) => ({
        ...next,
        chosen,
        // The turn still begins with the message it answers.
        prompt: ask.prompt,
        requestTriggerMetadata: ask.requestTriggerMetadata,
        turn: { ...turn, userMessageId: ask.turn.userMessageId },
      }));
    },
    plan,
  };
}
