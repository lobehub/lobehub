import useSWR from 'swr';

import {
  liveRefreshInterval,
  RUN_LIVE_REFRESH_MS,
  useRealtimeStatus,
  useRealtimeTopic,
} from '@/libs/realtime';
import { topicKeys } from '@/libs/swr/keys';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/** Poll cadence once the run is due — the cron dispatcher ticks every ~10 min. */
const POLL_INTERVAL_MS = 30_000;
const WORKTREE_POLL_INTERVAL_MS = 1500;
const WAITING_RUN_SLOT_POLL_INTERVAL_MS = 5000;
/** Start polling slightly before `runAt` so the first due tick isn't missed. */
const POLL_LEAD_MS = 60_000;

/**
 * Watch the open topic while it is parked as `scheduled` (rate-limit resume or
 * a deferred send) and pull the cron dispatch into the store when it happens.
 *
 * The dispatch is announced only as the run's start on the gateway socket (the hub's
 * `operation` topic), and not at all without push, so without this the stale rate-limit card,
 * the `scheduled` status and the missing stream all persist until an unrelated
 * SWR revalidation (blur→focus, reconnect) happens to refetch.
 *
 * Two triggers, one sync (`syncScheduledTopicRun`):
 * - on topic entry: an immediate check, catching a dispatch that happened
 *   while the topic wasn't open;
 * - around `runAt`: a 30s poll, armed just before the run is due. Far from
 *   `runAt` the "interval" is a single timer that lands at the window start,
 *   so an idle parked topic costs no recurring requests.
 *
 * Stops by itself: once the sync folds the dispatch in, the topic's status
 * leaves `scheduled` and the SWR key becomes null. From there
 * `useGatewayReconnect` (keyed off the synced `runningOperation`) attaches to
 * the live stream.
 */
export const useScheduledRunWatch = (topicId: string | null | undefined) => {
  // `null` = scheduled but no runAt recorded — treat as due now rather than
  // never (mirrors the dispatcher, whose due query requires runAt <= now but
  // whose writers always stamp one).
  const scheduledRunAt = useChatStore((s): string | null | undefined => {
    if (!topicId) return undefined;
    const topic = topicSelectors.getTopicById(topicId)(s);
    if (topic?.status !== 'scheduled') return undefined;
    return topic.metadata?.scheduledRun?.runAt ?? null;
  });
  const scheduledKind = useChatStore((s) =>
    topicId ? topicSelectors.getTopicById(topicId)(s)?.metadata?.scheduledRun?.kind : undefined,
  );
  const waitingSlotTransitioning = useChatStore((s) => {
    if (!topicId) return false;
    const topic = topicSelectors.getTopicById(topicId)(s);
    const run = topic?.metadata?.scheduledRun;
    if (topic?.status !== 'scheduled' || run?.kind !== 'waiting_run_slot') return false;
    return Boolean(run.claim || topic.metadata?.runningOperation);
  });
  const startingWorktree = scheduledKind === 'worktree_start';
  const waitingRunSlot = scheduledKind === 'waiting_run_slot';

  const realtime = useRealtimeStatus('operation');
  const watching = !!topicId && scheduledRunAt !== undefined;

  const { mutate } = useSWR(
    watching ? topicKeys.scheduledRunWatch(topicId) : null,
    () => useChatStore.getState().syncScheduledTopicRun(topicId!),
    {
      refreshInterval: () => {
        if (scheduledRunAt === undefined) return 0;
        if (startingWorktree || waitingSlotTransitioning) return WORKTREE_POLL_INTERVAL_MS;
        if (waitingRunSlot)
          return liveRefreshInterval(
            realtime,
            WAITING_RUN_SLOT_POLL_INTERVAL_MS,
            RUN_LIVE_REFRESH_MS,
          );
        const dueAt = scheduledRunAt ? new Date(scheduledRunAt).getTime() - POLL_LEAD_MS : 0;
        const untilDue = dueAt - Date.now();
        // Once due, the dispatch starting the run is announced on the gateway socket, so while
        // push is live the due poll is only a safety net.
        return untilDue > POLL_INTERVAL_MS
          ? untilDue
          : liveRefreshInterval(realtime, POLL_INTERVAL_MS, RUN_LIVE_REFRESH_MS);
      },
      revalidateOnFocus: true,
      shouldRetryOnError: false,
    },
  );
  useRealtimeTopic(watching ? { kind: 'operation', topicId: topicId! } : null, () => mutate());
};
