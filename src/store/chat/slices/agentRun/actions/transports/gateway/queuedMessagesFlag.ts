import type { FollowUpBehavior } from '@lobechat/types';

import { isGoOperation } from '@/helpers/topicHarness';
import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';
import { isClientHeldQueuedMessage } from '@/store/chat/slices/operation/types';
import type { ChatStore } from '@/store/chat/store';

import { queuedMessagesFlagOf } from '../../lifecycle/queuedFollowUpMode';

/**
 * The flag as written: `false` when nothing waits; otherwise the Follow-up
 * behavior the first waiting message was sent with, or `setting` when it
 * carries none and the server reads the user's setting at each decision.
 */
type FlagValue = false | FollowUpBehavior | 'setting';

interface FlagWrite {
  desired: FlagValue;
  sent?: FlagValue;
}

/** In-flight flag writes, keyed by server operation id. */
const flagWrites = new Map<string, FlagWrite>();

/**
 * Write one operation's flag in order. Queue then delete fires two writes; sent
 * concurrently, a delayed `true` could land after the `false` and end the run
 * with an empty queue. While a request is in flight only the latest wanted
 * value is kept, and it is sent once that request settles.
 */
const writeFlag = (
  serverOperationId: string,
  value: FlagValue,
  send: (value: FlagValue) => Promise<unknown>,
) => {
  const inFlight = flagWrites.get(serverOperationId);
  if (inFlight) {
    inFlight.desired = value;
    return;
  }

  const write: FlagWrite = { desired: value };
  flagWrites.set(serverOperationId, write);

  const drain = async () => {
    while (write.sent !== write.desired) {
      const next = write.desired;
      try {
        await send(next);
        write.sent = next;
      } catch (error) {
        console.error('[Gateway] setQueuedMessages failed:', error);
        // Retry only for a newer value; repeating the failed one would loop.
        if (write.desired === next) break;
      }
    }
    flagWrites.delete(serverOperationId);
  };

  void drain();
};

/**
 * Mirror whether a conversation still has messages queued behind its running
 * Gateway run, so the server-side run hands its turn back at the next step
 * boundary instead of finishing every remaining step before the follow-up
 * starts.
 *
 * Only top-level Gateway runs are flagged. A client-side run reads the queue
 * straight from the store, and a group member run belongs to its supervisor,
 * which owns the queue. Best-effort: a failed request only means the follow-up
 * waits for the run to end, which is how it behaved before the flag existed.
 */
export const syncQueuedMessagesFlag = (get: () => ChatStore, contextKey: string): void => {
  const state = get();
  // Follow-ups the server holds are its own to join or start; only the ones
  // this client still has to send make the run hand its turn back, and only
  // when nothing ahead of them in the queue waits for the run end.
  const flag: FlagValue = queuedMessagesFlagOf(state.queuedMessages?.[contextKey]);

  for (const id of state.operationsByContext?.[contextKey] ?? []) {
    const operation = state.operations?.[id];
    const serverOperationId = operation?.metadata.serverOperationId;
    if (
      !operation ||
      !serverOperationId ||
      isGoOperation(serverOperationId) ||
      operation.type !== 'execServerAgentRuntime' ||
      operation.status !== 'running'
    )
      continue;

    const parent = operation.parentOperationId
      ? state.operations[operation.parentOperationId]
      : undefined;
    if (parent?.type === 'execServerAgentRuntime') continue;

    const { agentShareId, topicId } = operation.context;
    // Share visitors have no access to the owner-scoped endpoint.
    if (agentShareId && !topicId) continue;

    writeFlag(serverOperationId, flag, (value) => {
      const pending = value !== false;
      const followUpMode = value === 'queue' || value === 'steer' ? value : undefined;
      return agentShareId
        ? shareChatService.setQueuedMessages(
            agentShareId,
            topicId!,
            serverOperationId,
            pending,
            ...(followUpMode ? [{ followUpMode }] : []),
          )
        : aiAgentService.setQueuedMessages({
            ...(followUpMode && { followUpMode }),
            operationId: serverOperationId,
            pending,
          });
    });
  }
};

/**
 * Flag a Gateway run that has just started, but only when messages were already
 * queued while it was being created. A run starts unflagged, so an empty queue
 * needs no request.
 */
export const flagQueuedMessagesOnRunStart = (get: () => ChatStore, contextKey: string): void => {
  if (!get().queuedMessages?.[contextKey]?.some(isClientHeldQueuedMessage)) return;

  syncQueuedMessagesFlag(get, contextKey);
};
