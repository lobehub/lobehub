import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentRunLlmExecutor } from '@lobechat/agent-runtime';
import {
  type RelayModelCallEvent,
  RelayModelCallEventSchema,
  type RelayModelCallRequest,
} from '@lobechat/proto/agent-runtime/host';
import { eq, sql } from 'drizzle-orm';
import type Redis from 'ioredis';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import {
  buildClientLlmWait,
  buildClientLlmWaitMessageError,
  MIN_CLIENT_LLM_WAIT_REMAINING_MS,
} from '@/server/modules/AgentRuntime/llmRelay/clientWait';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import {
  createClientLlmExecutorUnavailableError,
  getClientLlmWaitableReason,
  isClientLlmRelayError,
} from '@/server/modules/AgentRuntime/llmRelay/errors';
import {
  CLIENT_LLM_WAIT_CAPABILITY,
  LLM_RELAY_RENEWED_KEY_TTL_MS,
  UNLIMITED_LLM_RELAY_DEADLINES,
} from '@/server/modules/AgentRuntime/llmRelay/protocol';
import {
  type LlmRelayChannel,
  llmRelayRedis,
  RelayModelRuntime,
  withdrawLlmCall,
} from '@/server/modules/AgentRuntime/llmRelay/RelayModelRuntime';
import { canExecuteLlmCall } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { visitorOf } from '../turn/access';
import type { ClientWaitNote } from '../turn/clientWaits';
import { type HostOperation, isEnded, loadOperation } from './operation';

export interface ModelRelayServices {
  /** What the clients of the user follow the run on. */
  channel?: LlmRelayChannel;
  db: LobeChatDatabase;
  deployment: GoAgentRuntimeDeployment;
  /** Of the previous engine, because the device hands its answer in there. */
  redis?: Redis | null;
}

/** A model can think for a long time. Something has to pass, or a proxy ends the connection. */
const keepaliveMs = 15_000;

const event = (kind: MessageInitShape<typeof RelayModelCallEventSchema>['kind']) =>
  create(RelayModelCallEventSchema, { kind });

const executorOf = ({ llmExecutorJson }: RelayModelCallRequest) =>
  llmExecutorJson ? (JSON.parse(llmExecutorJson) as AgentRunLlmExecutor) : undefined;

/**
 * Whether the turn waits for a client that can take the call, as a step of the
 * previous engine did. The wait is stored before the engine hears of it, so a
 * client always finds what a waiting turn waits for.
 */
async function waitFor(
  db: LobeChatDatabase,
  request: RelayModelCallRequest,
  operation: HostOperation,
  executor: AgentRunLlmExecutor | undefined,
  error: unknown,
) {
  const reason = getClientLlmWaitableReason(error);
  const { assistantMessageId, callId, provider, summary, waitUntilMs } = request;
  if (!reason || summary || !assistantMessageId || !operation.topicId) return;
  // It would take the notice of the wait for the end of the run.
  if (executor && !executor.capabilities.includes(CLIENT_LLM_WAIT_CAPABILITY)) return;

  const wait = buildClientLlmWait({
    assistantMessage: { id: assistantMessageId },
    notAfter: waitUntilMs ? new Date(Number(waitUntilMs)).toISOString() : undefined,
    provider,
    reason,
  });
  const expiresAtMs = Date.parse(wait.expiresAt);
  if (expiresAtMs - Date.now() < MIN_CLIENT_LLM_WAIT_REMAINING_MS) return;

  const note: ClientWaitNote = {
    assistantMessageId,
    callId,
    expiresAt: wait.expiresAt,
    parkedAt: wait.parkedAt,
    provider,
    reason,
  };
  await db
    .update(agentOperations)
    .set({
      metadata: sql`jsonb_set(${agentOperations.metadata}, '{turn,clientWait}', ${JSON.stringify(note)}::jsonb)`,
    })
    .where(eq(agentOperations.id, operation.id));
  return {
    expiredErrorJson: JSON.stringify(
      createClientLlmExecutorUnavailableError(provider, 'wait_timeout', {
        waitedSince: wait.parkedAt,
      }),
    ),
    expiresAtMs: BigInt(expiresAtMs),
    noticeJson: JSON.stringify(buildClientLlmWaitMessageError(wait)),
  };
}

/** Resolves early once it is stopped, or the call is not wanted any more. */
const pause = (ms: number, signal: AbortSignal) => {
  let end = () => {};
  const over = new Promise<'quiet'>((resolve) => {
    end = () => resolve('quiet');
    signal.addEventListener('abort', end, { once: true });
  });
  const timer = setTimeout(end, ms);
  return {
    over,
    stop: () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      end();
    },
  };
};

/**
 * `HostService.RelayModelCall`: a device of the user calls a model that nothing
 * else reaches, the way it does for the previous engine. The device never hears
 * which engine asks.
 */
export async function* relayModelCall(
  {
    channel = createStreamEventManager(),
    db,
    deployment,
    redis = llmRelayRedis(),
  }: ModelRelayServices,
  request: RelayModelCallRequest,
  signal: AbortSignal,
): AsyncGenerator<RelayModelCallEvent> {
  const { callId, previousCallId, provider, turnId } = request;
  const operation = await loadOperation(db, turnId, request.scope);
  if (isEnded(operation)) throw new ConnectError('The turn has ended', Code.FailedPrecondition);
  // The provider belongs to who shares the agent, and the device to nobody the turn may ask.
  if (visitorOf(operation))
    throw new ConnectError('A visitor has no device', Code.PermissionDenied);
  const isOwn = (id: string) => id.startsWith(`${turnId}:`);
  if (!isOwn(callId) || (previousCallId && !isOwn(previousCallId)))
    throw new ConnectError('The call belongs to another turn', Code.InvalidArgument);

  const executor = executorOf(request);
  const call = {
    channelOperationId: executor?.channelOperationId,
    operationId: turnId,
    stepIndex: request.stepIndex,
    streamManager: channel,
    userId: operation.userId,
  };
  const start = async () => {
    if (!redis || !isGoLlmRelayReady(deployment))
      throw createClientLlmExecutorUnavailableError(provider, 'relay_unsupported');
    if (previousCallId) await withdrawLlmCall({ ...call, callId: previousCallId, redis });
    if (!canExecuteLlmCall(executor, provider, turnId))
      throw createClientLlmExecutorUnavailableError(provider, 'no_executor');
    const runtime = new RelayModelRuntime({
      ...call,
      // A summary is no answer in the conversation.
      assistantMessageId: (!request.summary && request.assistantMessageId) || undefined,
      attempt: request.attempt,
      callId,
      deadlines: UNLIMITED_LLM_RELAY_DEADLINES,
      keyTtlMs: LLM_RELAY_RENEWED_KEY_TTL_MS,
      preferredClientId: executor.clientId,
      provider,
      redis,
      runtimeProvider: request.runtimeProvider,
    });
    return { chat: await runtime.relayChat(request, { onProviderEvent, signal }), runtime };
  };

  // The model showed a sign of life that is no output. The engine measures how long it is silent.
  let isAlive = false;
  let heard = () => {};
  const onProviderEvent = () => {
    isAlive = true;
    heard();
  };

  let chat: Awaited<ReturnType<typeof start>>['chat'] | undefined;
  try {
    const started = await start();
    chat = started.chat;
    for (let done = false; !done;) {
      const next = chat.next();
      // It is still asked for when the engine is gone, and nobody waits for it then.
      next.catch(() => {});
      let output: Awaited<typeof next> | 'quiet';
      for (;;) {
        const quiet = pause(keepaliveMs, signal);
        heard = quiet.stop;
        if (isAlive) quiet.stop();
        try {
          output = await Promise.race([next, quiet.over]);
        } finally {
          quiet.stop();
        }
        if (output !== 'quiet') break;
        if (signal.aborted) return;
        const providerAlive = isAlive;
        isAlive = false;
        yield event({ case: 'chunks', value: { providerAlive } });
      }
      isAlive = false;
      done = output.done;
      if (output.chunks.length > 0)
        yield event({
          case: 'chunks',
          value: {
            chunks: output.chunks.map(({ data, id, type }) => ({
              dataJson: JSON.stringify(data ?? null),
              id,
              type,
            })),
          },
        });
    }
    yield event({ case: 'end', value: { usageEstimated: started.runtime.result.usageEstimated } });
  } catch (error) {
    if (signal.aborted) return;
    // Anything else is about this server, and the engine finds another one.
    if (!isClientLlmRelayError(error)) throw error;
    const wait = await waitFor(db, request, operation, executor, error);
    yield event({ case: 'failed', value: { errorJson: JSON.stringify(error), wait } });
  } finally {
    // Nobody reads on, so the device can stop.
    await chat?.cancel('interrupted');
  }
}
