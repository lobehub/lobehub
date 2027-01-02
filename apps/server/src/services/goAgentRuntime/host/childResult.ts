import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { type AgentState, getRunIdentity } from '@lobechat/agent-runtime';
import { type TurnScope, TurnScopeSchema } from '@lobechat/proto/agent-runtime/input';
import {
  type SignalRequest,
  SignalRequestSchema,
  type SignalResponse,
  SignalStatus,
  type ToolResult,
  ToolResultSchema,
} from '@lobechat/proto/agent-runtime/signal';
import {
  type GroupMemberAnchorMetadata,
  MessageGroupType,
  type UIChatMessage,
} from '@lobechat/types';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { agentOperations, messageGroups, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readRunHistory } from '@/server/modules/AgentRuntime/runHistory';
import {
  completeGroupActionMember,
  fillGroupTool,
  GroupMemberAnchorNotFoundError,
  type GroupMemberAnchorResult,
  type GroupMemberDeps,
} from '@/server/services/agentRuntime/AgentRuntimeService/groupMember';
import {
  queryMessagesFromDB,
  resolveLastAssistantContentFromThread,
} from '@/server/services/agentRuntime/AgentRuntimeService/messages';
import {
  completeSubAgentBridge,
  formatTimeoutDuration,
  isCallSubAgentToolMessage,
  type SubAgentBridgeDeps,
} from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridge';
import { SubAgentBridgeUndeliverableError } from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridgeError';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { controlDeferredToolResult } from '@/server/services/agentRuntime/hooks/deferredToolResultControl';
import type {
  GroupActionMemberBridgeParams,
  SubAgentBridgeParams,
} from '@/server/services/agentRuntime/types';
import type { HostKey } from '@/server/services/redis/agentRuntimeHost';

import { memberMessages } from './memberMessages';
import { type HostOperation, isEnded } from './operation';
import { materialsAfterChild, type RefreshServices } from './refresh';
import type { ToolReplyMetadata } from './reply';
import type { MemberAnchor } from './toolRow';
import { includesVisitor, operationState } from './turnState';

type BridgeDeps = GroupMemberDeps & SubAgentBridgeDeps;
/**
 * What the bridges only use on a parent of the previous engine, on a child that
 * has not ended, or on a final state without messages. Whatever else they come
 * to need has to be given here too.
 */
type Unused =
  | 'baseURL'
  | 'completeGroupActionMember'
  | 'completeSubAgentBridge'
  | 'completionLifecycle'
  | 'countFulfilledMemberAnchors'
  | 'interruptOperation'
  | 'maybeScheduleAsyncToolVerify'
  | 'queueService'
  | 'resolveLastAssistantMessageFromDB'
  | 'serverDB'
  | 'streamManager';
type BackfillValue = Parameters<MessageModel['updateToolMessage']>[1];

export interface ChildResultServices extends RefreshServices {
  db: LobeChatDatabase;
  /**
   * Hands the stored answers of background sub-agents of the topic to their
   * parent. Members of a group have none.
   */
  deliverBackgroundResults?: (operation: HostOperation, topicId: string) => Promise<void>;
  /** `TurnService.Signal`. */
  signal: (request: SignalRequest) => Promise<SignalResponse>;
}

/** The members a group action started. The last one to end finishes the action. */
interface StartedGroup {
  members: MemberAnchor[];
  parentOperationId: string;
  toolMessageId: string;
}

const keepMs = 7 * 24 * 60 * 60_000;
/** Only the first end of a child counts, so a repeated one is no news. */
const childSignal = (operationId: string) => `tool_result:child:${operationId}`;
const groupKey = (dispatchId: string): HostKey => `child:group:${dispatchId}`;
const memberKey = (anchorId: string): HostKey => `child:member:${anchorId}`;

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
  const deps: Omit<BridgeDeps, Unused> = {
    agentOperationModel: new AgentOperationModel(db, userId, workspaceId),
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
    delegate: {
      deliverBackgroundSubAgentResults: ({ topicId }: { topicId: string }) =>
        deliverBackgroundResults?.(parent, topicId),
    } as never,
    isCallSubAgentToolMessage: (id, threadId) =>
      isCallSubAgentToolMessage(deps as BridgeDeps, id, threadId),
    messageModel,
    queryMessagesFromDB: (state) =>
      queryMessagesFromDB({ messageModel: model, serverDB: db, userId } as never, state),
    resolveLastAssistantContentFromThread: (threadId) =>
      resolveLastAssistantContentFromThread({ messageModel: model } as never, threadId),
    tryResumeParentFromAsyncTool: async () => true,
  };

  return { deps: deps as BridgeDeps, filled: () => row, model };
}

type Bridge = ReturnType<typeof bridge>;

/** Messages of others for the parent. */
interface Heard {
  messages: UIChatMessage[];
  /**
   * Set when they are the whole conversation, which takes the place of what the
   * parent has: the time before it was read.
   */
  wholeAt?: number;
}

const loadTree =
  ({ model }: Bridge, { threadId, topicId }: HostOperation) =>
  () =>
    model.queryTopicMessageTree({ threadId, topicId: topicId! });

/**
 * The conversation as the supervisor's next step in the previous engine reads
 * it, once a member has put some of it into a summary. Any other change by a
 * member adds to the conversation, and is told by itself.
 */
async function summarizedConversation(
  { db }: ChildResultServices,
  target: Bridge,
  parent: HostOperation,
  scope: TurnScope,
  groupToolMessageId: string,
): Promise<Heard | undefined> {
  const call = await target.model.findById(groupToolMessageId);
  if (!call) return;
  const { threadId } = parent;
  // The supervisor waits since the call, so a later summary is not its own.
  const [summary] = await db
    .select({ id: messageGroups.id })
    .from(messageGroups)
    .innerJoin(messages, eq(messages.messageGroupId, messageGroups.id))
    .where(
      and(
        eq(messageGroups.topicId, parent.topicId!),
        eq(messageGroups.type, MessageGroupType.Compression),
        gt(messageGroups.updatedAt, call.createdAt),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
      ),
    )
    .limit(1);
  if (!summary) return;
  const wholeAt = Date.now();
  const state = operationState(parent, scope);
  const history = await readRunHistory(
    await target.deps.queryMessagesFromDB(state),
    getRunIdentity(state),
    { loadTree: loadTree(target, parent), threadId },
  );
  return { messages: history, wholeAt };
}

function resultOf(
  dispatchId: string,
  startedAtMs: number,
  value: BackfillValue,
  { messages: said, wholeAt }: Heard = { messages: [] },
): ToolResult {
  const metadata: ToolReplyMetadata = {
    mergeState: !value.replacePluginState || undefined,
    wholeConversationAt: wholeAt,
  };
  return create(ToolResultSchema, {
    content: value.content ?? '',
    dispatchId,
    errorJson: value.pluginError == null ? '' : JSON.stringify(value.pluginError),
    finishedAtMs: BigInt(Date.now()),
    messagesJson: said.length > 0 ? JSON.stringify(said) : '',
    metadataJson: JSON.stringify(metadata),
    startedAtMs: BigInt(startedAtMs),
    stateJson: value.pluginState ? JSON.stringify(value.pluginState) : '',
    success: value.pluginError == null,
  });
}

/** Gives a result to the parent. Returns it while the parent still waits for more. */
async function hand(
  services: ChildResultServices,
  parent: HostOperation,
  signalId: string,
  dispatchId: string,
  startedAtMs: number,
  { filled, model }: Bridge,
  /** What the child wrote where the parent reads it. */
  said?: Heard,
): Promise<BackfillValue | undefined> {
  const { db, signal } = services;
  const row = filled();
  if (!row) return;
  const result = resultOf(dispatchId, startedAtMs, row.value, said);
  const materials = await materialsAfterChild(services, parent, dispatchId, {
    content: result.content,
    state: row.value.pluginState,
    success: result.success,
  });
  if (materials) result.materialsPatchJson = JSON.stringify(materials);
  const status = await signal(
    create(SignalRequestSchema, {
      kind: { case: 'toolResult', value: result },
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
      return row.value;
    }
    case SignalStatus.TURN_ENDED: {
      // As before, a row the ended parent left empty still shows the answer.
      const stored = await model.updateToolMessage(row.id, row.value);
      if (!stored.success && !stored.notFound)
        throw new Error(`Cannot store the late result of ${row.id}`);
      return;
    }
    default: {
      throw new Error(`The parent turn did not take the result of its child: ${status}`);
    }
  }
}

/** What every end of a child is told with. */
interface EndedChild {
  /** The call of the parent that started it. */
  parentDispatchId: string;
  /** Of the parent. */
  scope: TurnScope;
  startedAtMs: number;
}

async function reportMember(
  services: ChildResultServices,
  parent: HostOperation,
  { parentDispatchId, scope, startedAtMs }: EndedChild,
  member: GroupActionMemberBridgeParams,
) {
  const target = bridge(services, parent, scope);
  await completeGroupActionMember(target.deps, member);
  const { anchorMessageId, groupToolMessageId, mode, onComplete, operationId } = member;
  const alone = anchorMessageId === groupToolMessageId;
  const dispatchId = alone ? parentDispatchId : anchorMessageId;
  const signalId = childSignal(operationId);
  // Of several members the action itself tells what each one said.
  const speaks = alone && mode === 'in_group' && onComplete === 'resume';
  let said: Heard | undefined;
  if (speaks) {
    said = await summarizedConversation(services, target, parent, scope, groupToolMessageId);
    said ??= {
      messages: await memberMessages(
        target.deps.queryMessagesFromDB,
        operationState(parent, scope),
        member,
        loadTree(target, parent),
      ),
    };
  }
  const taken = await hand(services, parent, signalId, dispatchId, startedAtMs, target, said);
  if (!taken || alone) return;
  const { content, pluginState } = taken;
  const result = { content: content ?? '', status: pluginState?.status };
  await services.stores
    .storeOf(parent)
    .set(memberKey(anchorMessageId), JSON.stringify(result), keepMs);
  await finishGroup(services, parent, parentDispatchId, scope);
}

async function reportSubAgent(
  services: ChildResultServices,
  parent: HostOperation,
  { parentDispatchId, scope, startedAtMs }: EndedChild,
  child: SubAgentBridgeParams,
) {
  const target = bridge(services, parent, scope);
  await completeSubAgentBridge(target.deps, child);
  const signalId = childSignal(child.operationId);
  await hand(services, parent, signalId, parentDispatchId, startedAtMs, target);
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
  const { db } = services;
  const { parentDispatchId } = scope;
  if (!operation.parentOperationId || !parentDispatchId) return;
  const parent = await readOperation(db, operation.parentOperationId);
  // The parent was deleted with its conversation.
  if (!parent?.topicId) return;
  const startedAtMs = (operation.startedAt ?? operation.createdAt).getTime();
  const ended = { parentDispatchId, scope, startedAtMs };

  const member = operation.metadata?.groupMemberBridge as
    Omit<GroupActionMemberBridgeParams, 'operationId' | 'reason'> | undefined;
  if (member)
    return reportMember(services, parent, ended, {
      ...member,
      finalState,
      operationId: operation.id,
      reason,
    });

  if (!operation.threadId) return;
  const [call] = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, parent.topicId),
        eq(messages.role, 'tool'),
        sql`${messages.metadata}->'turnAction'->>'dispatchId'=${parentDispatchId}`,
      ),
    );
  if (!call) return;
  const { timeLimit } = finalState;
  try {
    await reportSubAgent(services, parent, ended, {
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
}

/**
 * The end of an external agent a turn started. The previous engine ran it, and
 * tells its end to every kind of parent the same way.
 */
export async function reportExternalChild(
  services: ChildResultServices,
  child: GroupActionMemberBridgeParams | SubAgentBridgeParams,
) {
  const { db } = services;
  const callId = 'toolMessageId' in child ? child.toolMessageId : child.groupToolMessageId;
  const [parent, operation, [call]] = await Promise.all([
    readOperation(db, child.parentOperationId),
    readOperation(db, child.operationId),
    db
      .select({ dispatchId: sql<string>`${messages.metadata}->'turnAction'->>'dispatchId'` })
      .from(messages)
      .where(eq(messages.id, callId)),
  ]);
  const parentDispatchId = call?.dispatchId;
  // A visitor's turn starts no children, so nothing about one is lost here.
  const ended = parent?.topicId &&
    parentDispatchId && {
      parentDispatchId,
      scope: create(TurnScopeSchema, { parentDispatchId }),
      startedAtMs: (operation?.startedAt ?? operation?.createdAt ?? new Date()).getTime(),
    };
  if ('toolMessageId' in child) {
    if (!ended)
      throw new SubAgentBridgeUndeliverableError('placeholder_gone', {
        parentOperationId: child.parentOperationId,
        toolMessageId: callId,
      });
    return reportSubAgent(services, parent, ended, child);
  }
  if (!ended) throw new GroupMemberAnchorNotFoundError(callId, child.parentOperationId);
  return reportMember(services, parent, ended, child);
}

/** Called once a group action started its members. Any of them may have ended by now. */
export async function groupStarted(
  services: ChildResultServices,
  parent: HostOperation,
  dispatchId: string,
  scope: TurnScope,
  group: StartedGroup,
) {
  await services.stores.storeOf(parent).set(groupKey(dispatchId), JSON.stringify(group), keepMs);
  await finishGroup(services, parent, dispatchId, scope);
}

/**
 * Ends the group action when every member it started has reported. The members
 * and the action itself each check after leaving their own mark, so whichever
 * comes last does it, and a second try is a duplicate signal.
 */
async function finishGroup(
  services: ChildResultServices,
  starter: HostOperation,
  dispatchId: string,
  scope: TurnScope,
) {
  const { db, stores } = services;
  const store = stores.storeOf(starter);
  const stored = await store.get(groupKey(dispatchId));
  if (!stored) return;
  const group = JSON.parse(stored) as StartedGroup;
  // Go may not have written these rows yet.
  const members = await Promise.all(
    group.members.map(async (member): Promise<GroupMemberAnchorResult | undefined> => {
      const { agentId, content, id, metadata, settled, state } = member;
      const { groupMemberAnchor } = (metadata ?? {}) as {
        groupMemberAnchor?: GroupMemberAnchorMetadata;
      };
      const place = {
        agentId: groupMemberAnchor?.agentId ?? agentId,
        index: groupMemberAnchor?.index,
      };
      if (settled) return { ...place, content: content ?? '', status: state?.status as string };
      const result = await store.get(memberKey(id));
      return result ? { ...place, ...JSON.parse(result) } : undefined;
    }),
  );
  if (!members.every((member) => member !== undefined)) return;
  const parent = await readOperation(db, group.parentOperationId);
  if (!parent?.topicId) return;
  const target = bridge(services, parent, scope);
  await fillGroupTool(target.deps, {
    expectedMembers: members.length,
    groupToolMessageId: group.toolMessageId,
    members,
    parentOperationId: parent.id,
  });
  const { toolMessageId } = group;
  const said = await summarizedConversation(services, target, parent, scope, toolMessageId);
  const signalId = `tool_result:group:${dispatchId}`;
  await hand(services, parent, signalId, dispatchId, Date.now(), target, said);
}
