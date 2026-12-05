import type { FollowUpBehavior } from '@lobechat/types';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';

import { getFollowUpMode } from './followUpMode';

/**
 * What this queued message does: the Follow-up behavior it was sent with
 * (Cmd/Ctrl+Enter picks the opposite of the setting), else the setting now.
 */
export const followUpModeOf = (message: Pick<QueuedMessage, 'followUpMode'>): FollowUpBehavior =>
  message.followUpMode ?? getFollowUpMode();

/**
 * How many messages, from the head of the queue, steer the running turn. The
 * queue keeps its order: the first message to wait for the run end (Queue) or
 * that `canJoin` refuses holds everything behind it.
 */
export const leadingSteerCount = (
  queue: QueuedMessage[],
  canJoin: (message: QueuedMessage) => boolean = () => true,
): number => {
  const firstHeld = queue.findIndex(
    (message) => !canJoin(message) || followUpModeOf(message) !== 'steer',
  );
  return firstHeld === -1 ? queue.length : firstHeld;
};

/** Whether the queue's head steers the running turn: then the run hands its turn back for it. */
export const headSteers = (queue: QueuedMessage[] | undefined): boolean =>
  !!queue?.length && followUpModeOf(queue[0]) === 'steer';
