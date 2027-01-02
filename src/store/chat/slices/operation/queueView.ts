import type { ConversationContext, FollowUpBehavior } from '@lobechat/types';

import type { ChatStoreState } from '@/store/chat/initialState';
import { canSteerClientRun } from '@/store/chat/slices/agentRun/actions/transports/client/clientSteer';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { findUnwritten } from './landedMessages';
import { operationSelectors } from './selectors';
import {
  isDeliveringQueuedMessage,
  isServerDeliveringQueuedMessage,
  mergeQueuedMessages,
  type QueuedMessage,
} from './types';

/**
 * Where a follow-up the running turn takes in is:
 * - `waiting`: read once the current step finishes
 * - `stopping`: "Send now" is stopping the run for it
 * - `landing`: read; its message is about to show in the conversation
 */
export type PendingSteerState = 'landing' | 'stopping' | 'waiting';

export interface PendingSteer {
  message: QueuedMessage;
  state: PendingSteerState;
  /** Whether it can still be taken back for Edit or Delete. */
  withdrawable: boolean;
}

export interface QueueView {
  /** Follow-ups that join the running turn, shown in the conversation. */
  pending: PendingSteer[];
  /** Follow-ups that wait for a turn of their own, shown in the queue tray. */
  tray: QueuedMessage[];
}

const EMPTY_VIEW: QueueView = { pending: [], tray: [] };

/** How many waiting follow-ups, from the head, the running turn can take in. */
const joiningCount = (waiting: QueuedMessage[], followUpMode: FollowUpBehavior): number => {
  const held = waiting.findIndex(
    (message) => (message.followUpMode ?? followUpMode) !== 'steer' || !canSteerClientRun(message),
  );
  return held === -1 ? waiting.length : held;
};

/**
 * Split a conversation's follow-ups by where they show. One that joins the
 * running turn is shown in the conversation from the start, at the place its
 * message lands, so nothing moves when the agent reads it. One that waits for
 * a turn of its own, or that no run takes in any more, stays in the tray.
 */
export const selectQueueView =
  (context: ConversationContext, followUpMode: FollowUpBehavior) =>
  (s: ChatStoreState): QueueView => {
    if (!context.agentId) return EMPTY_VIEW;
    const key = messageMapKey(context);
    const queue = s.queuedMessages[key] ?? [];
    const landing = s.landingSteers[key] ?? [];
    const sending = s.sendingNow[key] ?? [];
    if (queue.length + landing.length + sending.length === 0) return EMPTY_VIEW;

    const waiting = queue.filter(
      (message) => !isServerDeliveringQueuedMessage(message) && !message.localSteer,
    );
    const runTakesThem =
      !operationSelectors.isQueueDrainedAtRunEnd(context)(s) &&
      (operationSelectors.getRunningQueueBlockingOperationIds(context)(s).length > 0 ||
        operationSelectors.isSteerHandoffPending(context)(s));
    const joining = new Set(
      runTakesThem ? waiting.slice(0, joiningCount(waiting, followUpMode)) : [],
    );
    const serverRunWithdraws = operationSelectors.isClaudeCodeServerRun(context)(s);
    const sendingIds = new Set(sending.map((message) => message.id));

    const pending: PendingSteer[] = landing.map((message) => ({
      message,
      state: 'landing' as const,
      withdrawable: false,
    }));
    // They are sent as one message, so they show as one from the click on.
    if (sending.length > 0)
      pending.push({
        message:
          sending.length === 1 ? sending[0] : { ...sending[0], ...mergeQueuedMessages(sending) },
        state: 'stopping',
        withdrawable: false,
      });
    const tray: QueuedMessage[] = [];
    for (const message of queue) {
      if (sendingIds.has(message.id)) continue;
      const delivering = isDeliveringQueuedMessage(message);
      if (!delivering && !joining.has(message)) {
        tray.push(message);
        continue;
      }
      pending.push({
        message,
        state: 'waiting',
        withdrawable:
          !delivering ||
          (message.localSteer === 'delivering'
            ? !!message.localSteerWithdrawable
            : serverRunWithdraws),
      });
    }

    const unwritten = new Set(
      findUnwritten(
        pending.map(({ message }) => message),
        s.dbMessagesMap[key],
      ),
    );
    return {
      pending: pending
        .filter(({ message }) => unwritten.has(message))
        .sort((a, b) => a.message.createdAt - b.message.createdAt),
      tray,
    };
  };
