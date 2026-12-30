import {
  agentShareFileAccessScope,
  type AgentShareVisitorIds,
  ordinaryFileAccessScope,
  type UIChatMessage,
} from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { ExecAgentTurnDeps } from '@/server/services/aiAgent/pipeline/execTurn';
import { resolveRunAttachments } from '@/server/services/aiAgent/pipeline/runAttachments';
import { resolveRunAgent, type RunTurn } from '@/server/services/aiAgent/pipeline/runInit';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import type { WebhookRouteGrant } from '@/server/services/inboundWebhook/routeGrant';
import { webhookRouteGrantKey } from '@/server/services/inboundWebhook/routeGrant';

import type { HostOperation } from '../host/operation';
import { open, seal } from '../host/seal';
import type { RunSource } from './collect';

/** What a request says about its turn and no table keeps. */
const keptParams = [
  'acceptsArtboardWorks',
  'acceptsFileWorks',
  'acceptsImageToolErrorCard',
  'additionalContexts',
  'additionalPluginIds',
  'agentConfigSnapshot',
  'agentId',
  'apiKeyId',
  'appContext',
  'botContext',
  'botPlatformContext',
  'chatConfigOverride',
  'clientIp',
  'clientProtocol',
  'disableLocalSystem',
  'disableSelfFeedbackIntentTool',
  'disableTools',
  'discordContext',
  'ephemeralUserMessage',
  'evalContext',
  'evalRuntime',
  'exclusivePluginIds',
  'existingMessageIds',
  'fileIds',
  'functionTools',
  'includeFinalState',
  'initialLlmCalls',
  'initialStepCount',
  'instructions',
  'llmExecutor',
  'localDeviceId',
  'maxLlmCalls',
  'maxSteps',
  'mentionedAgents',
  'model',
  'oauthClientId',
  'parentMessageId',
  'parentOperationId',
  'preserveThinkingOverride',
  'provider',
  'requireDevice',
  'resume',
  'runtimePrompt',
  'selectedSkillIds',
  'selectedToolIds',
  'slug',
  'snapshotFollowsCallerDevice',
  'stream',
  'suppressUserMessage',
  'timeLimitMs',
  'toolChoice',
  'toolModeOverride',
  'trigger',
  'userAgent',
  'userInterventionConfig',
] as const satisfies readonly (keyof InternalExecAgentParams)[];

type KeptTurn = Omit<
  RunTurn,
  'priorMessages' | 'requestTriggerMetadata' | 'runAttachments' | 'selfMessageIds'
>;

/**
 * Everything needed to collect the context of a turn again, by a process that
 * never saw the request. Text the user typed stays in its message.
 */
export interface TurnAsk {
  /** Where the agent runs in this turn, which a project or a sandbox may change. */
  agencyConfig?: RunSource['agent']['agentConfig']['agencyConfig'];
  attachments: { fileIds?: string[]; warnings: string[] };
  /** The model somebody chose for the rest of the turn, by the signal with this number. */
  chosen?: { model: string; provider: string; seq: number };
  fileTypes?: (string | undefined)[];
  /** The turn may read the conversations of visitors. */
  includesVisitors: boolean;
  inherited?: RunSource['inherited'];
  params: Partial<InternalExecAgentParams>;
  /** Only when no user message holds it. */
  prompt?: string;
  requestTriggerMetadata?: RunTurn['requestTriggerMetadata'];
  rootAgentId?: string;
  turn: KeptTurn;
  visitor?: AgentShareVisitorIds;
}

export function askOf({ agent, deps, inherited, params, rootAgentId, turn }: RunSource): TurnAsk {
  const {
    priorMessages: _priorMessages,
    requestTriggerMetadata,
    runAttachments,
    selfMessageIds: _selfMessageIds,
    ...facts
  } = turn;
  const { fileIds, warnings } = runAttachments;
  const { shareGate } = params;
  return {
    agencyConfig: agent.agentConfig.agencyConfig,
    attachments: { fileIds, warnings },
    fileTypes: params.files?.map(({ mimeType }) => mimeType),
    includesVisitors: !!deps.topicModel.includesShareVisitors,
    inherited,
    params: Object.fromEntries(
      keptParams.flatMap((name) => (params[name] === undefined ? [] : [[name, params[name]]])),
    ),
    ...(!turn.userMessageId && { prompt: params.prompt, requestTriggerMetadata }),
    rootAgentId,
    turn: facts,
    visitor: shareGate && {
      agentId: shareGate.agentId,
      shareId: shareGate.shareId,
      visitorUserId: shareGate.visitorUserId,
    },
  };
}

const context = (deployment: GoAgentRuntimeDeployment, turnId: string) => [
  'turn-ask',
  deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
  turnId,
];

/** Sealed, because operations are shown to more people than what a caller adds to a run. */
export const sealAsk = async (deployment: GoAgentRuntimeDeployment, turnId: string, ask: TurnAsk) =>
  Buffer.from(await seal(context(deployment, turnId), ask)).toString('base64');

export const openAsk = (deployment: GoAgentRuntimeDeployment, turnId: string, sealed: string) =>
  open<TurnAsk>(context(deployment, turnId), Buffer.from(sealed, 'base64'));

/**
 * Puts what a later look at the turn starts from into its row. A decision and a
 * choice of a model may do so at the same time, so each works on what is stored
 * by then.
 */
export const updateAsk = (
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  turnId: string,
  change: (ask: TurnAsk) => TurnAsk,
) =>
  db.transaction(async (tx) => {
    const [row] = await tx
      .select({ sealed: sql<string | null>`${agentOperations.metadata} #>> '{turn,ask}'` })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId))
      .for('update');
    if (!row?.sealed) return;
    const ask = await openAsk(deployment, turnId, row.sealed);
    const next = change(ask);
    if (next === ask) return;
    const sealed = await sealAsk(deployment, turnId, next);
    await tx
      .update(agentOperations)
      .set({
        metadata: sql`jsonb_set(${agentOperations.metadata}, '{turn,ask}', to_jsonb(${sealed}::text))`,
      })
      .where(eq(agentOperations.id, turnId));
  });

/** Loaded late: this service reaches most of the server, this file included. */
export async function turnDeps(
  db: LobeChatDatabase,
  { userId, workspaceId }: Pick<HostOperation, 'userId' | 'workspaceId'>,
  includeShareVisitor: boolean,
): Promise<ExecAgentTurnDeps> {
  const { AiAgentService } = await import('@/server/services/aiAgent');
  return new AiAgentService(db, userId, {
    includeShareVisitor,
    workspaceId: workspaceId ?? undefined,
  }).execAgentTurnDeps;
}

const never = async () => {};

/**
 * The conversation as the turn found it. Whatever was added since belongs to a
 * later turn, or was written by this one.
 */
async function readHistory(
  { messageModel, topicModel }: ExecAgentTurnDeps,
  { params: { appContext }, turn }: TurnAsk,
): Promise<UIChatMessage[]> {
  if (!appContext?.topicId) return [];
  const first = await messageModel.findById(turn.userMessageId ?? turn.assistantMessageId);
  if (!first) throw new Error('The messages of the turn are gone');
  const at = new Date(first.createdAt).getTime();
  const messages = await messageModel.query(
    {
      groupId: appContext.groupId ?? undefined,
      sessionId: appContext.sessionId ?? undefined,
      skipWorks: true,
      threadId: appContext.threadId ?? undefined,
      topicId: appContext.topicId,
      viewModelPluginState: true,
    },
    { allowShareVisitor: !!topicModel.includesShareVisitors },
  );
  return messages.filter(({ createdAt }) => new Date(createdAt).getTime() < at);
}

/**
 * Puts together what the process that accepted the turn had, from what is
 * stored. The agent, its settings and its tools are read as they are now.
 */
export async function restoreSource(
  db: LobeChatDatabase,
  operation: HostOperation,
  ask: TurnAsk,
): Promise<RunSource> {
  const deps = await turnDeps(db, operation, ask.includesVisitors);
  const { attachments, fileTypes, turn, visitor } = ask;
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const [message, priorMessages] = await Promise.all([
    turn.userMessageId ? deps.messageModel.findById(turn.userMessageId) : undefined,
    readHistory(deps, ask),
  ]);
  if (turn.userMessageId && !message) throw new Error('The message of the turn is gone');

  const grant = operation.metadata?.webhookRouteGrant as
    (WebhookRouteGrant & { operationId: string }) | undefined;
  const params: InternalExecAgentParams = {
    ...ask.params,
    ...(fileTypes && { files: fileTypes.map((mimeType) => ({ mimeType })) }),
    ...(grant && { [webhookRouteGrantKey]: grant }),
    prompt: message ? (message.content ?? '') : (ask.prompt ?? ''),
  };
  const runFacts = createRunFacts({ db, userId, workspaceId });
  const agent = await resolveRunAgent(deps, params, {
    runFacts,
    throwIfExecutionAborted: never,
    visitor,
  });
  const { shareGate } = agent;
  params.shareGate = shareGate;
  agent.agentConfig.agencyConfig = ask.agencyConfig;
  const runAttachments = await resolveRunAttachments(
    { ...deps, runFacts },
    {
      attachedFileIds: attachments.fileIds,
      fileAccessScope: shareGate ? agentShareFileAccessScope(shareGate) : ordinaryFileAccessScope,
      throwIfAborted: never,
    },
  );

  return {
    agent,
    deps,
    inherited: ask.inherited,
    operationId: operation.id,
    operationTaskId: operation.taskId ?? undefined,
    params,
    rootAgentId: ask.rootAgentId,
    runFacts,
    throwIfExecutionAborted: never,
    turn: {
      ...turn,
      priorMessages: priorMessages as RunTurn['priorMessages'],
      requestTriggerMetadata: (message?.metadata ??
        ask.requestTriggerMetadata ??
        {}) as RunTurn['requestTriggerMetadata'],
      runAttachments: {
        ...runAttachments,
        warnings: [...new Set([...attachments.warnings, ...runAttachments.warnings])],
      },
      selfMessageIds: new Set(
        [turn.userMessageId, turn.assistantMessageId].filter((id): id is string => !!id),
      ),
    },
  };
}
