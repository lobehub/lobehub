import { create } from '@bufbuild/protobuf';
import { ABORTED_TOOL_CONTENT, type ToolRunResult } from '@lobechat/agent-runtime';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import {
  SignalStatus,
  type ToolResult,
  ToolResultSchema,
} from '@lobechat/proto/agent-runtime/signal';
import { isRecord } from '@lobechat/utils/object';
import { and, desc, eq, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { agents, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { HostKey } from '@/server/services/redis/agentRuntimeHost';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import {
  type AsyncShellResultDeps,
  completeDeferredShell,
  type CompleteDeferredShellOutcome,
  type DeferredShellResult,
  type DeferredShellWait,
} from '../../agentRuntime/AgentRuntimeService/asyncShellResult';
import {
  DEFERRED_SHELL_MISS_GRACE_MS,
  DEFERRED_SHELL_MISS_TTL_SECONDS,
} from '../../agentRuntime/AgentRuntimeService/constants';
import { updateCard } from '../host/lateResult';
import { type HostOperation, isEnded } from '../host/operation';
import type { ToolReplyMetadata } from '../host/reply';
import { controlResult } from '../host/resultControl';
import { findTurn } from './access';
import { conflictOf } from './client';
import type { TurnServices } from './services';

type Services = Pick<TurnServices, 'db' | 'signal' | 'stores'>;

/** What proves that a client was given the call it reports on. */
export interface ClientClaim {
  dispatchId: string;
  grant: string;
}

/** The end of a command as a gateway reports it. */
export interface ReportedShellResult extends DeferredShellResult {
  /**
   * Set when the engine itself sent the call to the device. The gateway then
   * knows the call by this ID, and `toolCallId` is not the one of the model.
   */
  dispatchId?: string;
}

const encode = (value: unknown) => (value == null ? '' : JSON.stringify(value));

/** The row of a call, and under which ID the engine waits for its result. */
async function findCard(
  db: LobeChatDatabase,
  { id, userId }: HostOperation,
  toolMessageId: string,
) {
  const [card] = await db
    .select({
      content: messages.content,
      dispatchId: sql<string | null>`${messages.metadata} #>> '{turnAction,dispatchId}'`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, toolMessageId),
        eq(messages.userId, userId),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        notTrashed(messages.isDeleted),
      ),
    );
  return card;
}

/**
 * Hands over the result of a call that ended outside of this server. A turn that
 * is over takes none, so its card is changed here if nothing else answered it.
 * Of a turn that was stopped that is only done for commands left to the device.
 *
 * @returns false when the call has no card any more
 */
async function handOver(
  { db, signal }: Services,
  operation: HostOperation,
  toolMessageId: string,
  { content, deviceExecutionTime, error, executionTime, state, success }: ToolRunResult,
  { claim, leftToDevice }: { claim?: ClientClaim; leftToDevice?: boolean },
): Promise<boolean> {
  const card = await findCard(db, operation, toolMessageId);
  if (!card?.dispatchId) return false;
  const { dispatchId } = card;
  const metadata: ToolReplyMetadata = { deviceExecutionTime, executionTime };
  const result: ToolResult = create(ToolResultSchema, {
    content: content ?? '',
    dispatchId,
    errorJson: encode(error),
    finishedAtMs: BigInt(Date.now()),
    grant: claim?.grant,
    metadataJson: encode(metadata),
    startedAtMs: BigInt(Date.now() - (executionTime ?? 0)),
    stateJson: encode(state),
    success,
  });
  const answer = await signal({
    actorId: operation.userId,
    kind: { case: 'toolResult', value: result },
    signalId: `device_result:${dispatchId}`,
    turnId: operation.id,
  });
  // Any other conflict means that the call has a result already.
  if (answer?.status === SignalStatus.CONFLICT && conflictOf(answer) === 'grant') return false;
  if (answer && answer.status !== SignalStatus.TURN_ENDED) return true;

  const turn = await findTurn(db, operation.id);
  // The engine knows every turn that runs, so its answer is about to change.
  if (!isEnded(turn)) throw new Error(`Turn ${operation.id} cannot take a result yet`);
  if (turn.status === 'interrupted' && !leftToDevice) return true;
  const left = answer?.currentJson ? JSON.parse(answer.currentJson).content : undefined;
  const now = await findCard(db, operation, toolMessageId);
  if (!now) return false;
  if (!now.content || now.content === ABORTED_TOOL_CONTENT || now.content === left)
    await updateCard(
      db,
      operation,
      { dispatchId, toolMessageId },
      result,
      JSON.stringify({ content: now.content }),
    );
  return true;
}

/** The card of a call that the engine itself sent to a device. */
async function findDispatched(
  db: LobeChatDatabase,
  { id, topicId, userId }: HostOperation,
  dispatchId: string,
) {
  if (!topicId) return;
  const [card] = await db
    .select({
      id: messages.id,
      state: messagePlugins.state,
      toolCallId: messagePlugins.toolCallId,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        sql`${messages.metadata} #>> '{turnAction,dispatchId}' = ${dispatchId}`,
        notTrashed(messages.isDeleted),
      ),
    )
    .limit(1);
  return card;
}

const isParked = (state: unknown) =>
  isRecord(state) && isRecord(state.asyncShell) && state.status === 'pending';

/** Whether the engine may still store the card of a command that reported already. */
async function mayStillWait(
  { db, stores }: Services,
  turnId: string,
  toolCallId: string,
): Promise<DeferredShellWait> {
  const turn = await findTurn(db, turnId);
  const { status } = turn;
  if (isEnded({ status })) return 'operation_ended';
  if (status !== 'running') return 'no_step_in_flight';
  const store = stores.storeOf(turn);
  const key: HostKey = `tool:shell-miss:${turnId}:${toolCallId}`;
  await store.setNew(key, String(Date.now()), DEFERRED_SHELL_MISS_TTL_SECONDS * 1000);
  const since = Number((await store.get(key)) ?? Date.now());
  return Date.now() - since > DEFERRED_SHELL_MISS_GRACE_MS ? 'wait_expired' : 'awaiting';
}

/**
 * Takes the end of a command that a device kept running, as the previous engine
 * does. The engine writes the row, and only takes the first result.
 */
export async function completeShell(
  services: Services,
  turnId: string,
  { dispatchId, ...reported }: ReportedShellResult,
  placeholderWait?: AsyncShellResultDeps['placeholderWait'],
): Promise<CompleteDeferredShellOutcome> {
  const { db } = services;
  const operation = await findTurn(db, turnId);
  const { userId, workspaceId } = operation;
  let result = reported;
  let parkedId: string | undefined;
  if (dispatchId) {
    // The model can give two calls the same ID, so there is no other way to find it.
    const card = await findDispatched(db, operation, dispatchId);
    if (!card) return { handled: false, reason: 'placeholder_gone' };
    // Either the call has a result, or the engine does not wait yet. It then asks the
    // gateway, which keeps the result, as soon as it does. A signal would only wake a
    // turn that waits for something else by now.
    if (!isParked(card.state)) return { handled: true, resumed: false };
    parkedId = card.id;
    result = { ...reported, toolCallId: card.toolCallId ?? reported.toolCallId };
  }
  const model = new MessageModel(db, userId, workspaceId ?? undefined, undefined, {
    includeShareVisitor: true,
  });
  let success = false;
  const messageModel: AsyncShellResultDeps['messageModel'] = {
    findMessagePlugin: model.findMessagePlugin,
    findMessagePluginByToolCallId: model.findMessagePluginByToolCallId,
    updateToolMessage: async (id, { content, metadata, pluginError, pluginState }) => {
      const taken = await handOver(
        services,
        operation,
        id,
        {
          content: content ?? '',
          deviceExecutionTime: result.executionTimeMs,
          error: pluginError ?? undefined,
          executionTime: metadata?.toolExecutionTimeMs,
          state: pluginState,
          success,
        },
        { leftToDevice: true },
      );
      return { applied: taken, notFound: !taken, success: true };
    },
  };
  return completeDeferredShell(
    {
      archiveResult: async ({ maxLength, ...input }) =>
        (
          await archiveToolResultIfNeeded({
            ...input,
            identifier: LocalSystemIdentifier,
            limit: maxLength,
            serverDB: db,
            userId,
          })
        ).content,
      checkDeferredShellWait: (_turnId, toolCallId) => mayStillWait(services, turnId, toolCallId),
      controlCompletedToolResult: async (input) => {
        const controlled = await controlResult(model, operation, input);
        success = controlled.result.success;
        return controlled;
      },
      findParkedToolMessageId: async () => parkedId,
      messageModel,
      placeholderWait,
      // The engine goes on by itself.
      tryResumeParentFromAsyncTool: async () => true,
    },
    { operationId: turnId, result },
  );
}

/**
 * Takes the result of a call that a client ran for the turn, after the same
 * policy and size limit as any other result.
 */
export async function takeResult(
  services: Services,
  turnId: string,
  { content, error, executionTimeMs, state, success, toolCallId }: DeferredShellResult,
  claim?: ClientClaim,
): Promise<boolean> {
  const { db } = services;
  const operation = await findTurn(db, turnId);
  const { agentId, topicId, userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  if (!topicId) return false;
  const [row] = await db
    .select({
      apiName: messagePlugins.apiName,
      id: messages.id,
      identifier: messagePlugins.identifier,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messagePlugins.toolCallId, toolCallId),
        sql`${messages.metadata} ->> 'operationId' = ${turnId}`,
        claim && sql`${messages.metadata} #>> '{turnAction,dispatchId}' = ${claim.dispatchId}`,
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!row) return false;

  const model = new MessageModel(db, userId, workspaceId, undefined, { includeShareVisitor: true });
  const { blocked, result } = await controlResult(model, operation, {
    operationId: turnId,
    result: {
      content: content ?? '',
      error,
      executionTime: executionTimeMs,
      state,
      success,
    },
    toolMessageId: row.id,
  });
  const [agent] = agentId
    ? await db
        .select({
          limit: sql<number | null>`(${agents.chatConfig} ->> 'toolResultMaxLength')::int`,
        })
        .from(agents)
        .where(eq(agents.id, agentId))
    : [];
  const shown =
    !blocked && result.content
      ? await archiveToolResultIfNeeded({
          agentId,
          apiName: row.apiName ?? undefined,
          content: result.content,
          identifier: row.identifier ?? undefined,
          limit: agent?.limit ?? undefined,
          serverDB: db,
          toolCallId,
          topicId,
          userId,
          workspaceId,
        })
      : { content: result.content };
  return handOver(
    services,
    operation,
    row.id,
    { ...result, content: shown.content, deviceExecutionTime: executionTimeMs },
    { claim },
  );
}
