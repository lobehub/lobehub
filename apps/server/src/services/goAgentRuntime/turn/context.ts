import { randomUUID } from 'node:crypto';

import { getCompressionThresholdFor } from '@lobechat/agent-runtime';
import { DEFAULT_DRIFT_MULTIPLIER } from '@lobechat/context-engine';
import type { ContextEstimate, EstimateContextRequest } from '@lobechat/proto/agent-runtime/turn';
import type { TurnContext, TurnContextLlmCall, TurnContextSummary } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { AiModelModel } from '@/database/models/aiModel';
import { agentOperations, agents, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { withoutTurnShare } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import { branchHead } from '@/database/utils/turnBranch';
import {
  type GoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { toUserModelRowFacts } from '@/server/modules/Mecha/ModelParams/providers';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { assertCanUseAgentRunConversation } from '@/server/routers/lambda/aiAgent/guards';
import { resolveContextWindowTokens } from '@/server/services/agentRuntime/AgentRuntimeService/contextWindow';
import { resolveRunAgent } from '@/server/services/aiAgent/pipeline/runInit';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { type HostOperation, isEnded } from '../host/operation';
import { nextEngineOf } from '../nextEngine';
import { openAsk, type TurnAsk, turnDeps } from '../start/ask';
import { buildRunState, collectContext, type RunSource } from '../start/collect';
import { acceptedTurn } from '../start/launch';
import { buildEstimateRequest } from '../start/request';
import { snapshotStore } from '../start/snapshots';
import { toolCatalog } from '../toolCatalog';
import { openTurn, type TurnCaller, turnNotFound } from './access';
import type { TurnServices } from './services';
import { readView } from './view';

type Services = Pick<TurnServices, 'db' | 'estimate' | 'view'>;

const name = z.string().min(1).max(256);
export const contextQuery = z
  .object({
    agentId: name,
    model: name,
    provider: name,
    threadId: name.optional(),
    topicId: name.optional(),
  })
  .refine(({ threadId, topicId }) => !threadId || !!topicId);
export type ContextQuery = z.infer<typeof contextQuery>;

const owned = ({ userId, workspaceId }: TurnCaller, table: typeof agents | typeof topics) =>
  workspaceId
    ? eq(table.workspaceId, workspaceId)
    : and(isNull(table.workspaceId), eq(table.userId, userId));

/** A conversation this engine runs, or a new one of an agent that uses it. */
async function openConversation(
  db: LobeChatDatabase,
  caller: TurnCaller,
  { agentId, threadId, topicId }: ContextQuery,
) {
  const { userId } = caller;
  const workspaceId = caller.workspaceId ?? undefined;
  await assertCanUseWorkspaceAgent({ agentId, db, userId, workspaceId });
  if (!topicId) {
    const [agent] = await db
      .select({ config: agents.chatConfig })
      .from(agents)
      .where(and(eq(agents.id, agentId), notTrashed(agents.isDeleted), owned(caller, agents)));
    if (agent?.config?.newTopicHarness !== 'go-v1') throw turnNotFound();
    return;
  }
  await assertCanUseAgentRunConversation({ db, topicId, userId, workspaceId });
  const [topic] = await db
    .select({
      agentId: topics.agentId,
      createdAt: topics.createdAt,
      groupId: topics.groupId,
      metadata: topics.metadata,
      projectId: topics.projectId,
    })
    .from(topics)
    .where(
      and(
        eq(topics.id, topicId),
        notTrashed(topics.isDeleted),
        isNull(topics.senderId),
        owned(caller, topics),
      ),
    );
  if (!topic) throw turnNotFound();
  // A turn goes on after its topic was switched back, and until another round begins there.
  const isOnGo = async () => (await nextEngineOf(db, topic)).engine === 'go-v1';
  if (!(await branchHead(db, caller, topicId, threadId)) && !(await isOnGo())) throw turnNotFound();
  return topic;
}

/** What the user's last turn in this conversation settled about its surroundings. */
async function lastAsk(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  { userId }: TurnCaller,
  { agentId, threadId, topicId }: ContextQuery,
): Promise<TurnAsk | undefined> {
  if (!topicId) return;
  const [operation] = await db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.topicId, topicId),
        threadId ? eq(agentOperations.threadId, threadId) : isNull(agentOperations.threadId),
        eq(agentOperations.agentId, agentId),
        eq(agentOperations.userId, userId),
        isNull(agentOperations.parentOperationId),
        withoutTurnShare(),
        sql`${agentOperations.metadata} #>> '{turn,deploymentId}' = ${deployment.AGENT_RUNTIME_DEPLOYMENT_ID}`,
      ),
    )
    .orderBy(desc(agentOperations.createdAt))
    .limit(1);
  const sealed = operation && acceptedTurn(operation)?.ask;
  // Without its key, or from another version, there is only less to go by.
  return sealed ? openAsk(deployment, operation.id, sealed).catch(() => undefined) : undefined;
}

const never = async () => {};

/** The next turn of a conversation, before its message is written. */
async function nextTurn(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  caller: TurnCaller,
  query: ContextQuery,
): Promise<RunSource> {
  const { agentId, model, provider, threadId, topicId } = query;
  const topic = await openConversation(db, caller, query);
  const last = await lastAsk(db, deployment, caller, query);
  const workspaceId = caller.workspaceId ?? null;
  const deps = await turnDeps(db, { userId: caller.userId, workspaceId }, false);
  const params: InternalExecAgentParams = {
    agentId,
    appContext: {
      ...last?.params.appContext,
      groupId: topic?.groupId,
      scope: last?.params.appContext?.scope ?? (threadId ? 'thread' : 'main'),
      threadId,
      topicId,
    },
    clientProtocol: last?.params.clientProtocol,
    localDeviceId: last?.params.localDeviceId,
    model,
    prompt: '',
    provider,
    suppressUserMessage: true,
    trigger: last?.params.trigger ?? 'chat',
    userInterventionConfig: last?.params.userInterventionConfig,
  };
  const runFacts = createRunFacts({
    db,
    userId: caller.userId,
    workspaceId: workspaceId ?? undefined,
  });
  const agent = await resolveRunAgent(deps, params, { runFacts, throwIfExecutionAborted: never });
  // Collecting a turn pins its topic to where it runs. This one never runs.
  const topicModel = Object.create(deps.topicModel, { updateMetadata: { value: never } });
  return {
    agent,
    deps: { ...deps, topicModel },
    operationId: `estimate_${randomUUID()}`,
    params,
    runFacts,
    throwIfExecutionAborted: never,
    turn: {
      canUseDevice: true,
      deviceAccessReason: 'first-party',
      isFixedDeviceTarget: false,
      projectId: topic?.projectId ?? undefined,
      requestTriggerMetadata: {},
      topicBoundDeviceId: topic?.metadata?.boundDeviceId,
      ...last?.turn,
      // No row has this ID. It asks for what earlier requests added to the context.
      assistantMessageId: `estimate_${randomUUID()}`,
      model,
      priorMessages: undefined,
      provider,
      runAttachments: { warnings: [] },
      selfMessageIds: new Set(),
      topicId: topicId ?? '',
      userMessageId: undefined,
    },
  };
}

async function estimate(services: Pick<Services, 'estimate'>, request: EstimateContextRequest) {
  let response = await services.estimate(request);
  if (response.needCatalog) {
    request.toolset!.catalogJson = toolCatalog().json;
    response = await services.estimate(request);
  }
  if (!response.estimate)
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'No estimate' });
  return response.estimate;
}

type EstimatePart = ContextEstimate['sections'][number];

const leafPart = ({ estimated, id, label, tokens }: EstimatePart) => ({
  estimated,
  id,
  label,
  tokens: Number(tokens),
});
const partWithItems = (part: EstimatePart) => ({
  ...(part.children.length > 0 && { children: part.children.map(leafPart) }),
  ...leafPart(part),
});
/** A section of the estimate, its parts and theirs, with the counts as numbers. */
const contextPart = (part: EstimatePart): TurnContext['sections'][number] => ({
  ...(part.children.length > 0 && { children: part.children.map(partWithItems) }),
  ...leafPart(part),
});

/** `compactsAt` is the size at which this conversation is summarized. */
export const publicEstimate = (found: ContextEstimate, compactsAt?: number): TurnContext => {
  const budget = Number(found.budget);
  const input = Number(found.input);
  return {
    budget,
    // The previous engine's rule decides this, not the estimate of the engine.
    compression: compactsAt !== undefined && input > compactsAt ? 'may_compress' : 'none',
    compressionThreshold: compactsAt,
    estimated: true,
    estimator: found.estimator,
    input,
    media: Number(found.media),
    model: found.model,
    overage: Math.max(0, input - budget),
    pendingActions: found.pendingActions,
    provider: found.provider,
    remaining: budget - input,
    reserved: Number(found.reserved),
    sections: found.sections.map(contextPart),
    unknown: found.unknown,
    window: Number(found.window),
  };
};

/**
 * How large the next request of a conversation is without the message that is
 * still being typed. It is collected like a real one, and nothing is written.
 */
export async function previewContext(
  services: Services,
  caller: TurnCaller,
  query: ContextQuery,
  deployment: GoAgentRuntimeDeployment = requireGoAgentRuntimeDeployment(),
): Promise<TurnContext> {
  const { db } = services;
  const { deps, ...source } = await nextTurn(db, deployment, caller, query);
  const state = await buildRunState({ ...source, deps });
  const { previous, store } = snapshotStore({ getView: services.view });
  const run = await collectContext(deps, state, store);
  const { topicId, threadId } = query;
  const branch = topicId ? await branchHead(db, caller, topicId, threadId) : undefined;
  const request = await buildEstimateRequest({
    db,
    deployment,
    place: {
      branchId: branch?.id ?? '',
      generation: branch?.generation ?? 1,
      historyRev: branch?.historyRev ?? 0,
    },
    run,
    snapshots: previous,
  });
  const found = await estimate(services, request);
  // A turn that runs has not stored all it added to the conversation.
  if (branch?.activeTurnId) found.unknown.push('uncommitted_tail');
  const window = await resolveContextWindowTokens(state.modelRuntimeConfig);
  const enabled = state.world?.agent?.chatConfig?.enableContextCompression ?? true;
  const threshold = getCompressionThresholdFor(
    { enabled, maxWindowToken: window ?? undefined },
    state.messages,
  );
  return publicEstimate(
    found,
    enabled ? Math.floor(threshold / DEFAULT_DRIFT_MULTIPLIER) : undefined,
  );
}

const shownRequests = 8;

/** The model requests whose answers are stored, the newest last. */
async function storedRequests(
  db: LobeChatDatabase,
  { id, topicId, userId }: HostOperation,
): Promise<{ llmCalls: TurnContextLlmCall[]; moreLlmCalls: boolean }> {
  if (!topicId) return { llmCalls: [], moreLlmCalls: false };
  const answers = await db
    .select({
      createdAt: messages.createdAt,
      id: messages.id,
      model: messages.model,
      number: sql<number>`(row_number() over (order by ${messages.createdAt}, ${messages.id}))::int`,
      provider: messages.provider,
      usage: messages.usage,
    })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        eq(messages.role, 'assistant'),
        isNotNull(messages.usage),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(shownRequests + 1);
  const llmCalls = answers.slice(0, shownRequests).map((answer) => ({
    llmCallId: answer.id,
    cached: answer.usage?.inputCachedTokens,
    input: answer.usage?.totalInputTokens,
    iterationNo: answer.number,
    model: answer.model ?? '',
    output: answer.usage?.totalOutputTokens,
    provider: answer.provider ?? '',
    sentAtMs: answer.createdAt.getTime(),
    total: answer.usage?.totalTokens,
  }));
  return { llmCalls: llmCalls.reverse(), moreLlmCalls: answers.length > shownRequests };
}

/** The last request as its provider counted it. */
async function measured(
  db: LobeChatDatabase,
  { userId, workspaceId }: HostOperation,
  { llmCallId, input, model, provider, sentAtMs, ...usage }: TurnContextLlmCall,
): Promise<TurnContext | undefined> {
  if (input === undefined) return;
  const row = await new AiModelModel(db, userId, workspaceId ?? undefined).findByIdAndProvider(
    model,
    provider,
  );
  const modelFacts = { cards: [], model, provider, userModelRow: row && toUserModelRowFacts(row) };
  const window = (await resolveContextWindowTokens({ model, modelFacts, provider })) ?? 0;
  return {
    llmCallId,
    estimated: false,
    input,
    model,
    provider,
    remaining: window - input,
    reserved: 0,
    sampledAt: sentAtMs,
    sections: [],
    usage: {
      inputCachedTokens: usage.cached,
      totalInputTokens: input,
      totalOutputTokens: usage.output,
      totalTokens: usage.total,
    },
    window,
  };
}

/** The requests of a turn so far, and how large the next one of its conversation is. */
export async function contextSummary(
  services: Services,
  caller: TurnCaller,
  turnId: string,
  deployment: GoAgentRuntimeDeployment = requireGoAgentRuntimeDeployment(),
): Promise<TurnContextSummary> {
  const { db } = services;
  const { operation, scope } = await openTurn(db, turnId, caller);
  const { agentId, threadId, topicId } = operation;
  if (scope !== 'owner' || !agentId || !topicId) throw turnNotFound();
  const live = isEnded(operation) ? undefined : await readView(services.view, turnId);
  const model = live?.model ?? operation.model;
  const provider = live?.provider ?? operation.provider;
  if (!model || !provider) throw turnNotFound();
  const [preview, requests] = await Promise.all([
    previewContext(
      services,
      caller,
      { agentId, model, provider, threadId: threadId ?? undefined, topicId },
      deployment,
    ),
    storedRequests(db, operation),
  ]);
  const last = requests.llmCalls.at(-1);
  const accepted = acceptedTurn(operation);
  return {
    ...requests,
    generation: live?.generation ?? accepted?.generation ?? 0,
    historyRev: live?.historyRev ?? accepted?.historyRev ?? 0,
    last: last && (await measured(db, operation, last)),
    operationId: turnId,
    preview,
    turnId,
  };
}
