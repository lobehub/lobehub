import type { FollowUpBehavior } from '@lobechat/types';

import {
  isClientHeldQueuedMessage,
  isServerDeliveringQueuedMessage,
  type QueuedMessage,
} from '@/store/chat/slices/operation/types';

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

/**
 * Whether a message waits for the run end, so one sent now waits behind it even
 * when it steers. Takes the setting, for a component to follow its changes, and
 * an optional `canJoin` predicate for runs (e.g. local CLIs) where attachments
 * or rich selections also wait for the run to end.
 */
export const queueWaitsForRunEnd = (
  queue: QueuedMessage[],
  setting: FollowUpBehavior,
  canJoin: (message: QueuedMessage) => boolean = () => true,
): boolean =>
  queue.some(
    (message) =>
      !isServerDeliveringQueuedMessage(message) &&
      ((message.followUpMode ?? setting) === 'queue' || !canJoin(message)),
  );

/** Whether the queue's head steers the running turn: then the run hands its turn back for it. */
export const headSteers = (queue: QueuedMessage[] | undefined): boolean =>
  !!queue?.length && followUpModeOf(queue[0]) === 'steer';

/**
 * What the queued-messages flag of a server run says: `false` when this client
 * holds nothing to send; otherwise whether the run hands its turn back for
 * what it holds — decided in queue order, so a follow-up the server holds
 * ahead (sent in Queue mode) keeps a later client-held Steer from cutting the
 * run short. `setting` when nothing up to it carries its own behavior: the
 * server then reads the user's setting at each decision.
 */
export const queuedMessagesFlagOf = (
  queue: QueuedMessage[] | undefined,
): false | FollowUpBehavior | 'setting' => {
  const firstHeld = queue?.findIndex(isClientHeldQueuedMessage) ?? -1;
  if (!queue || firstHeld === -1) return false;
  const upToIt = queue.slice(0, firstHeld + 1);
  if (upToIt.every((message) => !message.followUpMode)) return 'setting';
  return upToIt.every((message) => followUpModeOf(message) === 'steer') ? 'steer' : 'queue';
};
