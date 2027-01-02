'use client';

import type { UIChatMessage } from '@lobechat/types';
import { type ComponentProps, memo, useMemo } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { contextSelectors, useConversationStore } from '@/features/Conversation/store';
import { useUserAvatar } from '@/hooks/useUserAvatar';
import { getOptimisticMessageMedia } from '@/store/chat/slices/agentRun/actions/entries/conversationLifecycle/optimisticMessageMedia';
import type { PendingSteer } from '@/store/chat/slices/operation/queueView';
import { reconstructUploadFilesFromQueue } from '@/store/chat/slices/operation/types';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { ChatItem } from '../../../ChatItem';
import { useConversationResourceAccess } from '../../../hooks/useConversationResourceAccess';
import { useQueuedMessageActions } from '../../../hooks/useQueuedMessageActions';
import { useQueueView } from '../../../hooks/useQueueView';
import { useSteerStopFeedback } from '../../../hooks/useSteerStopFeedback';
import UserMessageContent from '../../../Messages/User/components/MessageContent';
import PendingSteerActions from '../../../Messages/User/components/PendingSteerActions';
import SteerMarker from '../../../Messages/User/components/SteerMarker';
import { animateSteerBubble } from '../../../utils/steerTransition';

type PendingSteerBubbleProps = PendingSteer &
  Omit<ComponentProps<typeof PendingSteerActions>, 'state' | 'showStopHint'>;

const PendingSteerBubble = memo<PendingSteerBubbleProps>(
  ({ message, state, withdrawable, onDelete, onEdit, ...actions }) => {
    const activeWorkspaceId = useActiveWorkspaceId();
    const avatar = useUserAvatar();
    const title = useUserStore(userProfileSelectors.displayUserName);
    const showSender = Boolean(activeWorkspaceId);
    const conversationKey = useConversationStore(contextSelectors.composerKey);
    const feedback = useSteerStopFeedback(state === 'stopping' ? conversationKey : undefined);

    const content = useMemo(
      (): UIChatMessage => ({
        content: message.content,
        createdAt: message.createdAt,
        editorData: message.editorData,
        id: message.id,
        metadata: { ...message.metadata, steer: true },
        role: 'user',
        updatedAt: message.createdAt,
        ...(message.filesPreview?.length &&
          getOptimisticMessageMedia(reconstructUploadFilesFromQueue(message.filesPreview))),
      }),
      [message],
    );

    return (
      <ChatItem
        avatar={{ avatar, title }}
        data-queued-steer={message.id}
        message={message.content}
        messageLeading={<SteerMarker feedback={feedback} />}
        placement={'right'}
        ref={animateSteerBubble}
        showAvatar={showSender}
        showTitle={showSender}
        time={message.createdAt}
        actionAddon={
          <PendingSteerActions
            {...actions}
            showStopHint={feedback === 'slow'}
            state={state}
            onDelete={withdrawable ? onDelete : undefined}
            onEdit={withdrawable ? onEdit : undefined}
          />
        }
      >
        <UserMessageContent {...content} />
      </ChatItem>
    );
  },
);

PendingSteerBubble.displayName = 'PendingSteerBubble';

/**
 * Follow-ups on their way into the running turn, shown under the last row:
 * exactly where their message lands once the agent reads it.
 */
const PendingSteers = memo(() => {
  const { pending } = useQueueView();
  const { canUseResource } = useConversationResourceAccess();
  const { edit, isSending, remove, sendNow, withdrawing } = useQueuedMessageActions();

  if (pending.length === 0) return null;

  const waiting = pending.filter(({ state }) => state === 'waiting').map(({ message }) => message);
  const lastWaitingId = waiting.at(-1)?.id;

  return pending.map(({ message, state, withdrawable }) => (
    <PendingSteerBubble
      busy={withdrawing?.id === message.id ? withdrawing.action : undefined}
      caption={message.id === lastWaitingId}
      key={message.id}
      message={message}
      state={state}
      withdrawable={withdrawable && canUseResource}
      onDelete={() => void remove(message)}
      onEdit={() => void edit(message)}
      // Those before it go along: sent alone, it would overtake them.
      onSendNow={canUseResource && !isSending ? () => void sendNow(waiting) : undefined}
    />
  ));
});

PendingSteers.displayName = 'PendingSteers';

export default PendingSteers;
