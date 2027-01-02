import { useEffect, useRef } from 'react';

import {
  liveRefreshInterval,
  type RealtimeTopic,
  useRealtimeTopics,
  useRealtimeTopicsStatus,
} from '@/libs/realtime';

const RETRY_INTERVAL_MS = 2000;
/** Retry cadence while run notices are live: the run's start re-reads the list at once. */
export const LIVE_RETRY_INTERVAL_MS = 10_000;
const MAX_RETRIES = 15;
const NO_TOPICS: RealtimeTopic[] = [];

/**
 * Refetch the project topic list until a just-created topic shows up in it.
 *
 * The route moves to the new topic as soon as the send adopts its optimistic
 * row, before the server has persisted it, so the first refetch can come back
 * without it — and the list only polls for in-flight rows it already holds.
 * The topic's run starting (and its settle repeat) re-reads the list at once;
 * retries close the gap without push and are a slower safety net with it. A
 * send that fails drops the optimistic row, which ends the loop as well.
 * Bounded so a topic that never lands in this project cannot refetch forever.
 */
export const useRevalidateWhileUnlisted = (
  unlisted: boolean,
  topicId: string | undefined,
  revalidate: () => unknown,
) => {
  const revalidateRef = useRef(revalidate);
  revalidateRef.current = revalidate;

  const topics: RealtimeTopic[] = topicId ? [{ kind: 'operation', topicId }] : NO_TOPICS;
  useRealtimeTopics(unlisted ? topics : NO_TOPICS, () => {
    void revalidateRef.current();
  });
  const intervalRef = useRef(RETRY_INTERVAL_MS);
  intervalRef.current = liveRefreshInterval(
    useRealtimeTopicsStatus(topics),
    RETRY_INTERVAL_MS,
    LIVE_RETRY_INTERVAL_MS,
  );

  useEffect(() => {
    if (!unlisted) return;
    void revalidateRef.current();
    let retries = 0;
    let timer: ReturnType<typeof setTimeout>;
    // Each retry reads the cadence anew, so push going up or down never restarts the count.
    const schedule = () => {
      timer = setTimeout(() => {
        retries += 1;
        if (retries > MAX_RETRIES) return;
        void revalidateRef.current();
        schedule();
      }, intervalRef.current);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [unlisted, topicId]);
};
