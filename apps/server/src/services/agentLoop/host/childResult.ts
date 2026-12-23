import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentState } from '@lobechat/agent-runtime';
import { and, eq, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { TurnScope } from '@/server/modules/AgentLoop/proto/input_pb';
import {
  type SignalRequest,
  SignalRequestSchema,
  type SignalResponse,
  SignalStatus,
  type ToolResult,
  ToolResultSchema,
} from '@/server/modules/AgentLoop/proto/signal_pb';
import {
  completeGroupActionMember,
  completeGroupMemberBarrier,
  type GroupMemberDeps,
} from '@/server/services/agentRuntime/AgentRuntimeService/groupMember';
import { resolveLastAssistantContentFromThread } from '@/server/services/agentRuntime/AgentRuntimeService/messages';
import {
  completeSubAgentBridge,
  formatTimeoutDuration,
  isCallSubAgentToolMessage,
  type SubAgentBridgeDeps,
} from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridge';
import { SubAgentBridgeUndeliverableError } from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridgeError';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { controlDeferredToolResult } from '@/server/services/agentRuntime/hooks/deferredToolResultControl';
import type { GroupActionMemberBridgeParams } from '@/server/services/agentRuntime/types';
import type { HostStore } from '@/server/services/redis/loopHost';

import { type HostOperation, isEnded } from './operation';
import type { ToolReplyMetadata } from './reply';
import { includesVisitor, operationState } from './turnState';

type BridgeDeps = GroupMemberDeps & SubAgentBridgeDeps;
type BackfillValue = Parameters<MessageModel['updateToolMessage']>[1];

export interface ChildResultServices {
  db: LobeChatDatabase;
  /**
   * Hands the stored answers of background sub-agents of the topic to their
   * parent. Members of a group have none.
   */
  deliverBackgroundResults?: (operation: HostOperation, topicId: string) => Promise<void>;
  /** `TurnService.Signal`. */
  signal: (request: SignalRequest) => Promise<SignalResponse>;
  store: HostStore;
}

/** The members a group action started. The last one to end finishes the action. */
interface StartedGroup {
  anchorIds: string[];
  expectedMembers: number;
  parentOperationId: string;
  toolMessageId: string;
}

const keepMs = 7 * 24 * 60 * 60_000;
const groupKey = (dispatchId: string) => `group:${dispatchId}`;
const memberKey = (anchorId: string) => `member:${anchorId}`;

const readOperation = async (db: LobeChatDatabase, id: string) => {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
  return row as HostOperation | undefined;
};

/**
 * What the previous engine's bridges work with. They assemble the result, and
 * the row they would fill with it is returned instead, because it is Go's.
 */
function bridge(
  { db, deliverBackgroundResults }: ChildResultServices,
  parent: HostOperation,
  scope: TurnScope,
) {
  const { userId } = parent;
  const workspaceId = parent.workspaceId ?? undefined;
  const model = new MessageModel(db, userId, workspaceId, undefined, {
    includeShareVisitor: includesVisitor(parent, scope),
  });
  let row: { id: string; value: BackfillValue } | undefined;
  const messageModel: MessageModel = Object.assign(Object.create(model) as MessageModel, {
    updateToolMessage: (async (id, value) => {
      // The start receipt of a background child is settled already. Its answer
      // is stored next to it, which Go has no part in.
      if (!value.onlyIfEmpty) return model.updateToolMessage(id, value);
      row = { id, value };
      return { applied: true, success: true };
    }) as MessageModel['updateToolMessage'],
  });
  const deps: BridgeDeps = {
    completeGroupMemberBarrier: async () => false,
    controlCompletedToolResult: (input) =>
      controlDeferredToolResult(
        {
          dispatcher: hookDispatcher,
          loadDurableHooks: async () => undefined,
          loadState: async (id) => {
            const run = id === parent.id ? parent : await readOperation(db, id);
            return run?.userId === userId ? operationState(run) : null;
          },
          messageModel: model,
          userId,
          workspaceId,
        },
        input,
      ),
    coordinator: { loadAgentState: async () => null } as never,
    countFulfilledMemberAnchors: async () => Infinity,
    delegate: {
      deliverBackgroundSubAgentResults: ({ topicId }: { topicId: string }) =>
        deliverBackgroundResults?.(parent, topicId),
    } as never,
    isCallSubAgentToolMessage: (id, threadId) => isCallSubAgentToolMessage(deps, id, threadId),
    messageModel,
    resolveLastAssistantContentFromThread: (threadId) =>
      resolveLastAssistantContentFromThread({ messageModel: model } as never, threadId),
    tryResumeParentFromAsyncTool: async () => true,
  } satisfies Partial<BridgeDeps> as never;

  return { deps, filled: () => row, model };
}

type Bridge = ReturnType<typeof bridge>;

function resultOf(dispatchId: string, startedAtMs: number, value: BackfillValue): ToolResult {
  const metadata: ToolReplyMetadata = { mergeState: !value.replacePluginState || undefined };
  return create(ToolResultSchema, {
    content: value.content ?? '',
    dispatchId,
    errorJson: value.pluginError == null ? '' : JSON.stringify(value.pluginError),
    finishedAtMs: BigInt(Date.now()),
    metadataJson: JSON.stringify(metadata),
    startedAtMs: BigInt(startedAtMs),
    stateJson: value.pluginState ? JSON.stringify(value.pluginState) : '',
    success: value.pluginError == null,
  });
}

/** Gives a result to the parent. Returns whether the parent still waits for more. */
async function hand(
  { db, signal }: ChildResultServices,
  parent: HostOperation,
  signalId: string,
  dispatchId: string,
  startedAtMs: number,
  { filled, model }: Bridge,
): Promise<boolean> {
  const row = filled();
  if (!row) return false;
  const status = await signal(
    create(SignalRequestSchema, {
      kind: { case: 'toolResult', value: resultOf(dispatchId, startedAtMs, row.value) },
      sentAtMs: BigInt(Date.now()),
      signalId,
      turnId: parent.id,
    }),
  ).then(
    (response) => response.status,
    async (error) => {
      // Go may have dropped the parent already. The database then knows.
      const current = await readOperation(db, parent.id);
      if (!current || isEnded(current)) return SignalStatus.TURN_ENDED;
      // Whatever the parent said, the child's own event has to come again.
      throw new ConnectError(`Cannot reach the parent turn: ${error}`, Code.Unavailable);
    },
  );
  switch (status) {
    case SignalStatus.ACCEPTED:
    case SignalStatus.CONFLICT:
    case SignalStatus.DUPLICATE: {
      return true;
    }
    case SignalStatus.TURN_ENDED: {
      // As before, a row the ended parent left empty still shows the answer.
      const stored = await model.updateToolMessage(row.id, row.value);
      if (!stored.success && !stored.notFound)
        throw new Error(`Cannot store the late result of ${row.id}`);
      return false;
    }
    default: {
      throw new Error(`The parent turn did not take the result of its child: ${status}`);
    }
  }
}

/** The end of a child turn, told to the call of the parent that started it. */
export async function reportChild(
  services: ChildResultServices,
  operation: HostOperation,
  scope: TurnScope,
  finalState: AgentState,
  /** Why the child ended, or `timeout` when Go stopped it at its time limit. */
  reason: string,
) {
  const { db, store } = services;
  const { parentDispatchId } = scope;
  if (!operation.parentOperationId || !parentDispatchId) return;
  const parent = await readOperation(db, operation.parentOperationId);
  // The parent was deleted with its conversation.
  if (!parent?.topicId) return;
  const target = bridge(services, parent, scope);
  const signalId = `tool_result:child:${operation.id}`;
  const startedAtMs = (operation.startedAt ?? operation.createdAt).getTime();

  const member = operation.metadata?.groupMemberBridge as
    Omit<GroupActionMemberBridgeParams, 'operationId' | 'reason'> | undefined;
  if (member) {
    await completeGroupActionMember(target.deps, {
      ...member,
      finalState,
      operationId: operation.id,
      reason,
    });
    const alone = member.anchorMessageId === member.groupToolMessageId;
    const dispatchId = alone ? parentDispatchId : member.anchorMessageId;
    const taken = await hand(services, parent, signalId, dispatchId, startedAtMs, target);
    if (!taken || alone) return;
    await store.set(memberKey(member.anchorMessageId), '1', keepMs);
    await finishGroup(services, parentDispatchId, scope);
    return;
  }

  if (!operation.threadId) return;
  const [call] = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, parent.topicId),
        eq(messages.role, 'tool'),
        sql`${messages.metadata}->'loopAction'->>'dispatchId'=${parentDispatchId}`,
      ),
    );
  if (!call) return;
  const { timeLimit } = finalState;
  try {
    await completeSubAgentBridge(target.deps, {
      errorMessage:
        reason === 'timeout' && timeLimit
          ? `Sub-agent timed out after ${formatTimeoutDuration(timeLimit.timeoutMs)}`
          : undefined,
      finalState,
      operationId: operation.id,
      parentOperationId: parent.id,
      reason,
      threadId: operation.threadId,
      toolMessageId: call.id,
    });
  } catch (error) {
    // The conversation was deleted meanwhile.
    if (error instanceof SubAgentBridgeUndeliverableError) return;
    throw error;
  }
  await hand(services, parent, signalId, parentDispatchId, startedAtMs, target);
}

/** Called once a group action started its members. Any of them may have ended by now. */
export async function groupStarted(
  services: ChildResultServices,
  dispatchId: string,
  scope: TurnScope,
  group: StartedGroup,
) {
  await services.store.set(groupKey(dispatchId), JSON.stringify(group), keepMs);
  await finishGroup(services, dispatchId, scope);
}

/**
 * Ends the group action when every member it started has reported. The members
 * and the action itself each check after leaving their own mark, so whichever
 * comes last does it, and a second try is a duplicate signal.
 */
async function finishGroup(services: ChildResultServices, dispatchId: string, scope: TurnScope) {
  const { db, store } = services;
  const stored = await store.get(groupKey(dispatchId));
  if (!stored) return;
  const group = JSON.parse(stored) as StartedGroup;
  const ended = await Promise.all(group.anchorIds.map((id) => store.get(memberKey(id))));
  if (!ended.every(Boolean)) return;
  const parent = await readOperation(db, group.parentOperationId);
  if (!parent?.topicId) return;
  const target = bridge(services, parent, scope);
  await completeGroupMemberBarrier(target.deps, {
    // Any anchor: it only has to differ from the row of the action.
    anchorMessageId: group.anchorIds[0],
    expectedMembers: group.expectedMembers,
    groupToolMessageId: group.toolMessageId,
    parentOperationId: group.parentOperationId,
  });
  const startedAtMs = Date.now();
  await hand(services, parent, `tool_result:group:${dispatchId}`, dispatchId, startedAtMs, target);
}
