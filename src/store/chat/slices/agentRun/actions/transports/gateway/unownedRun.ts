import type { MuxOpLifecycleMessage } from '@lobechat/agent-gateway-client';

import { RUN_SETTLE_DELAY_MS } from '@/libs/realtime/hub';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import type { ChatStore } from '@/store/chat/store';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';

import { isLocalStopNotice } from './runOperationMetadata';

/**
 * Re-read the topic list a run's transition touched, at once and again after
 * the hub's settle delay. The notice can beat the run's own writes (the
 * topic's `runningOperation` marker, the operation row's status) to the
 * database, and nothing else re-reads the list for a run started elsewhere:
 * the first read alone could show a CLI-started run as idle until the next
 * focus, or keep a finished one spinning. Two reads per transition, no poll.
 */
const refreshRunTopicList = (get: () => ChatStore, agentId: string, groupId?: string): void => {
  const key = topicMapKey({ agentId, groupId });
  const refresh = () => {
    get().refreshTopic(key).catch(console.error);
  };
  refresh();
  setTimeout(refresh, RUN_SETTLE_DELAY_MS);
};

/**
 * React to a run this tab is not streaming. The hub announces every op the
 * user owns, and for a run the server started on its own — a background
 * sub-agent's result waking its parent, a run from another tab — that notice
 * is the only signal this tab gets.
 *
 * - A top-level run starting: refetch its topic so the row carries the run's
 *   `runningOperation` marker; the conversation's `useGatewayReconnect` then
 *   attaches to it exactly as on a page load.
 * - A child run starting or ending: refetch the topic's threads so it shows
 *   up as a sub-agent (right panel, the result message's thread link); when
 *   its parent is not streaming here (a background sub-agent), refetch the
 *   messages on its end too so its tool card settles.
 * - A top-level run ending that this tab neither followed nor stopped: refetch
 *   its messages and row, in case the live attach missed a short run.
 */
export const followUnownedRun = (get: () => ChatStore, lifecycle: MuxOpLifecycleMessage): void => {
  const { agentId, groupId, parentOperationId, topicId } = lifecycle.meta ?? {};
  if (!agentId || !topicId) return;

  const state = get();
  if (state.gatewayConnections[lifecycle.operationId]) return;

  if (lifecycle.status === 'running' && !parentOperationId) {
    // A run this tab just started is announced before its own connection is
    // registered (even before its runtime operation exists — only the send
    // is in flight); following it would open a second, resuming stream that
    // leaves the original run's spinner on forever. Such a turn is already
    // in progress on the topic here — a server-started run (a wake-up after
    // the parent's turn ended) is not.
    if (operationSelectors.isInputLoadingByContext({ agentId, topicId })(state)) return;

    refreshRunTopicList(get, agentId, groupId);
    return;
  }

  const ended =
    lifecycle.status === 'completed' ||
    lifecycle.status === 'error' ||
    lifecycle.status === 'interrupted';

  // The running notice can beat the topic's running marker to the database,
  // and a short wake-up may finish before anything else refetches the topic
  // — so its end converges the conversation even if the live attach missed.
  if (!parentOperationId) {
    // A turn of this tab still finishing, or stopped here, settles through its own stream.
    if (isLocalStopNotice(state.operations, lifecycle)) return;
    if (ended && !operationSelectors.isInputLoadingByContext({ agentId, topicId })(state)) {
      state.refreshMessages({ agentId, topicId }).catch(console.error);
      refreshRunTopicList(get, agentId, groupId);
    }
    return;
  }

  // The parent's stream carries the child's result but never the topic's
  // thread list, so the sub-agent list refreshes either way.
  if (lifecycle.status === 'running' || ended) state.refreshThreads(topicId).catch(console.error);
  if (ended && !state.gatewayConnections[parentOperationId]) {
    state.refreshMessages({ agentId, topicId }).catch(console.error);
  }
};
