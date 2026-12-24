import { agentShareFileAccessScope, ordinaryFileAccessScope } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { Plan } from '@/server/modules/AgentLoop/proto/signal_pb';
import { resolveRunAttachments } from '@/server/services/aiAgent/pipeline/runAttachments';
import { resolveRunAgent, type RunTurn } from '@/server/services/aiAgent/pipeline/runInit';
import { resolveTurnTarget } from '@/server/services/aiAgent/pipeline/turnSetup';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import type { HostOperation } from '../host/operation';
import { askOf, keepAsk, openAsk, type TurnAsk, turnDeps } from './ask';
import { buildRunState, collectContext, type RunSource } from './collect';
import { followUpSettingsOf, noteFollowUpSettings } from './followUpSettings';
import { acceptedTurn, storedHooks } from './launch';
import { buildPlan } from './request';

/** The request of the run the previous engine would start for a decision. */
export type RenewalParams = Partial<InternalExecAgentParams>;

export interface Renewal {
  /** To be called once the turn goes on with the plan. */
  keep: () => Promise<void>;
  plan: Plan;
}

const never = async () => {};
/** What earlier requests added stays with the engine. */
const nothingAdded = async () => ({ snapshots: {}, storeFailed: false });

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
  const { readLiveShareGate } = await import('@/server/services/aiAgent/pipeline/deferredInit');
  const isChild = !!first.parentOperationId;
  const params: InternalExecAgentParams = {
    ...request,
    acceptsArtboardWorks: request.acceptsArtboardWorks ?? first.acceptsArtboardWorks,
    acceptsFileWorks: request.acceptsFileWorks ?? first.acceptsFileWorks,
    acceptsImageToolErrorCard: request.acceptsImageToolErrorCard ?? first.acceptsImageToolErrorCard,
    agentId: first.agentId ?? operation.agentId ?? undefined,
    appContext: {
      ...request.appContext,
      ...(isChild && first.appContext),
      threadId: operation.threadId ?? undefined,
      topicId: operation.topicId,
    } as InternalExecAgentParams['appContext'],
    model: request.model ?? chosen?.model,
    prompt: request.prompt ?? '',
    provider: request.provider ?? chosen?.provider,
    resume: true,
    shareGate: visitor && (await readLiveShareGate({ db, userId }, visitor)),
    ...(isChild && {
      maxSteps: request.maxSteps ?? first.maxSteps,
      parentOperationId: first.parentOperationId,
    }),
  };

  const runFacts = createRunFacts({ db, userId, workspaceId });
  const agent = await resolveRunAgent(deps, params, { runFacts, throwIfExecutionAborted: never });
  const { appContext, botContext } = params;
  const { shareGate } = agent;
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
  deployment: LoopDeployment,
  operation: HostOperation,
  request: RenewalParams,
): Promise<Renewal> {
  const sealed = acceptedTurn(operation)?.ask;
  if (!sealed) throw new Error('The turn does not say what was asked');
  const ask = await openAsk(deployment, operation.id, sealed);
  const source = await renewedSource(db, operation, ask, request);
  const state = await buildRunState(source);
  const run = await collectContext(source.deps, state, nothingAdded);
  const plan = await buildPlan({ db, deployment, hookTypes: storedHooks(operation), run });
  const deviceId = state.binding?.device?.id;
  return {
    keep: async () => {
      await noteFollowUpSettings(db, operation.id, {
        ...followUpSettingsOf(source.params, !!source.agent.shareGate),
        ...(deviceId && { deviceId }),
      });
      const { turn, ...next } = askOf(source);
      await keepAsk(db, deployment, operation.id, {
        ...next,
        chosen: ask.chosen,
        // The turn still begins with the message it answers.
        prompt: ask.prompt,
        requestTriggerMetadata: ask.requestTriggerMetadata,
        turn: { ...turn, userMessageId: ask.turn.userMessageId },
      });
    },
    plan,
  };
}
