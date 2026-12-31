import {
  deriveFlowRuns,
  dropAbandonedBranches,
  type FlowRun,
  type FlowSourceMessage,
  GroupManagementApiName,
  GroupManagementIdentifier,
} from '@lobechat/builtin-tool-group-management';
import {
  type ConversationContext,
  getGroupMemberAnchorIndex,
  type GroupFlowUpdateState,
  type UIChatMessage,
} from '@lobechat/types';
import { useEffect, useMemo, useState } from 'react';

import { getPendingInterventions } from '@/features/Conversation/store/slices/data/pendingInterventions';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useChatStore } from '@/store/chat';
import { operationSelectors, topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

const EMPTY_MESSAGES: UIChatMessage[] = [];
const EMPTY_RUNS: FlowRun[] = [];

/** Its work is only here while it goes on; what it asks for is in there. */
const awaitsApproval = (message: UIChatMessage) =>
  !!message.tasks && getPendingInterventions(message.tasks).length > 0;

const toFlowSource = (message: UIChatMessage): FlowSourceMessage => {
  const index = getGroupMemberAnchorIndex(message);
  return {
    agentId: message.agentId,
    awaitsApproval: awaitsApproval(message),
    content: message.content,
    cost: message.usage?.cost ?? message.metadata?.usage?.cost,
    createdAt: Number(new Date(message.createdAt)),
    id: message.id,
    memberAnchor:
      index === undefined
        ? undefined
        : { agentId: message.metadata?.groupMemberAnchor?.agentId, index },
    parentId: message.parentId,
    pluginState: message.pluginState,
    role: message.role,
    updatedAt: Number(new Date(message.updatedAt)),
  };
};

/** Compression folds old messages away; a run in them still counts. */
const unfold = (messages: UIChatMessage[]): UIChatMessage[] =>
  messages.flatMap((message) =>
    message.compressedMessages ? [message, ...message.compressedMessages] : [message],
  );

export const useNow = (enabled: boolean): number => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);

  return now;
};

const useTopicMessages = (context: ConversationContext) => {
  const key = messageMapKey(context);
  return useChatStore((s) => s.dbMessagesMap[key]) ?? EMPTY_MESSAGES;
};

/**
 * Whether the leader is at work. After a reload the topic says so before the
 * stream is back; until one of them is sure the messages alone decide.
 */
const useLeaderActive = (context: ConversationContext): boolean | undefined => {
  const running = useChatStore(operationSelectors.isAgentRuntimeRunningByContext(context));
  const resuming = useChatStore(
    (s) =>
      !!context.topicId &&
      !!topicSelectors.getTopicById(context.topicId)(s)?.metadata?.runningOperation,
  );
  return running ? true : resuming ? undefined : false;
};

export interface FlowRuns {
  /** The leader is working right now. */
  isActive: boolean;
  /** The run people mean when they say "this one". */
  latest?: FlowRun;
  runs: FlowRun[];
}

/** Every run of the flow in this topic, read from its messages. */
export const useFlowRuns = (context: ConversationContext): FlowRuns => {
  const messages = useTopicMessages(context);
  const active = useLeaderActive(context);
  const stepByStep = useAgentGroupStore(
    (s) =>
      agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.config?.flow?.stepByStep ??
      false,
  );
  const tipId = useChatStore((s) => s.messagesMap[messageMapKey(context)]?.at(-1)?.id);

  const source = useMemo(() => {
    const hasFlow = messages.some(
      (message) => message.compressedMessages || message.pluginState?.flow,
    );
    if (!hasFlow) return undefined;
    return dropAbandonedBranches(unfold(messages).map(toFlowSource), tipId);
  }, [messages, tipId]);

  const ticking = !!source && active !== false;
  const now = useNow(ticking);

  return useMemo(() => {
    const runs = source ? deriveFlowRuns(source, { active, now, stepByStep }) : EMPTY_RUNS;
    return { isActive: active !== false, latest: runs.at(-1), runs };
  }, [active, now, source, stepByStep]);
};

/**
 * Messages the members' work of a flow hangs off. Their threads open from the
 * run itself, so the topic list does not have to name every one of them.
 */
export const listFlowSourceIds = (messages: UIChatMessage[]): Set<string> => {
  const all = unfold(messages);
  const ids = new Set(all.filter((item) => item.pluginState?.flow).map((item) => item.id));
  for (const item of all)
    if (item.parentId && ids.has(item.parentId) && getGroupMemberAnchorIndex(item) !== undefined)
      ids.add(item.id);
  return ids;
};

export const useFlowSourceIds = (context: ConversationContext): Set<string> => {
  const messages = useTopicMessages(context);
  return useMemo(() => listFlowSourceIds(messages), [messages]);
};

/** The latest change to the flow made by talking, in this topic. */
export const useLatestFlowUpdate = (
  context: ConversationContext,
): GroupFlowUpdateState | undefined => {
  const messages = useTopicMessages(context);
  return useMemo(() => {
    const message = messages.findLast(
      (item) =>
        item.role === 'tool' &&
        item.plugin?.identifier === GroupManagementIdentifier &&
        item.plugin.apiName === GroupManagementApiName.updateFlow &&
        item.pluginState?.type === 'updateFlow',
    );
    return message?.pluginState as GroupFlowUpdateState | undefined;
  }, [messages]);
};

/** When the turn a message belongs to began, i.e. the user message before it. */
export const useTurnStart = (context: ConversationContext, messageId: string): number => {
  const messages = useTopicMessages(context);
  return useMemo(() => turnStartOf(messages, messageId), [messages, messageId]);
};

export const turnStartOf = (messages: UIChatMessage[], messageId: string): number => {
  const all = unfold(messages);
  const at = Number(new Date(all.find((item) => item.id === messageId)?.createdAt ?? 0));
  return Math.max(
    0,
    ...all
      .filter((item) => item.role === 'user' && Number(new Date(item.createdAt)) <= at)
      .map((item) => Number(new Date(item.createdAt))),
  );
};
