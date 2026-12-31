import { type FlowMemberResult, stripVerdict } from '@lobechat/builtin-tool-group-management';
import { type ConversationContext, ThreadStatus, type UIChatMessage } from '@lobechat/types';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { getToolDisplayName } from '@/features/Conversation/Messages/AssistantGroup/toolDisplayNames';
import { useChatStore } from '@/store/chat';
import { threadSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { firstLine, readFailure } from './format';

export interface FlowMemberLive {
  /** One line: what it is doing, or what it delivered. */
  activity: string;
  cost?: number;
  duration: number;
  /** Messages of its own thread, while it works. */
  messages?: UIChatMessage[];
  threadId?: string;
}

const THREAD_REFRESH_INTERVAL = 2000;

/**
 * A member at work. Its result lands on the conversation only at the end, so
 * until then its own thread is polled for what it is doing.
 */
export const useFlowMember = (
  context: ConversationContext,
  member: FlowMemberResult,
  { active, now }: { active: boolean; now: number },
): FlowMemberLive => {
  const { t } = useTranslation('agentGroup');
  const key = messageMapKey(context);
  const anchor = useChatStore((s) =>
    s.dbMessagesMap[key]?.find((message) => message.id === member.messageId),
  );
  const sourceThreadId = useChatStore(
    (s) => threadSelectors.getIsolationThreadBySourceMsgId(member.messageId)(s)?.id,
  );
  const threadId = member.threadId ?? anchor?.taskDetail?.threadId ?? sourceThreadId;
  const isWorking = active && member.status === 'pending';

  // The thread is created after the call; look it up until it is there.
  const refreshThreads = useChatStore((s) => s.refreshThreads);
  const isLookingUp = isWorking && !threadId;
  useEffect(() => {
    if (!isLookingUp) return;
    const timer = setInterval(() => void refreshThreads(), THREAD_REFRESH_INTERVAL);
    return () => clearInterval(timer);
  }, [isLookingUp, refreshThreads]);

  const useEnablePollingTaskStatus = useChatStore((s) => s.useEnablePollingTaskStatus);
  const { data } = useEnablePollingTaskStatus(threadId, member.messageId, isWorking);
  const detail = anchor?.taskDetail;

  const startedAt = member.startedAt ?? now;
  const isStopped = member.status === 'stopped' || (!active && member.status === 'pending');
  const duration =
    isStopped && !member.endedAt ? 0 : Math.max(0, (member.endedAt ?? now) - startedAt);
  const cost = member.cost ?? data?.cost?.total ?? detail?.totalCost;

  const describe = (): string => {
    if (member.status === 'error')
      return firstLine(readFailure(member.content)) || t('flow.member.failed');
    if (member.status === 'completed') return firstLine(stripVerdict(member.content));
    if (isStopped) return t('flow.member.stopped');
    if (detail?.status === ThreadStatus.Completed) return t('flow.member.handingIn');
    if (member.awaitsApproval) return t('flow.member.awaitsApproval');
    const activity = data?.currentActivity;
    if (activity?.type === 'tool_calling' && activity.apiName)
      return getToolDisplayName(activity.apiName, {
        identifier: activity.identifier,
        isRunning: true,
      });
    if (activity?.type === 'tool_result' && activity.apiName)
      return getToolDisplayName(activity.apiName, { identifier: activity.identifier });
    const preview = activity?.contentPreview && firstLine(activity.contentPreview);
    return preview || t('flow.member.working');
  };

  return { activity: describe(), cost, duration, messages: anchor?.tasks, threadId };
};
