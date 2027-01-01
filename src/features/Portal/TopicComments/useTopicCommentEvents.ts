'use client';

import { useEffect, useMemo, useRef } from 'react';

import {
  liveRefreshInterval,
  type RealtimeTopic,
  useRealtimeTopics,
  useRealtimeTopicsStatus,
} from '@/libs/realtime';
import { isPageVisible } from '@/utils/client/pageVisibility';

const EVENT_DEBOUNCE_INTERVAL = 250;
/** Reconciliation poll while the topic's stream is not live. */
export const TOPIC_COMMENTS_POLL_INTERVAL = 30_000;
const POLLING_MAX_BACKOFF_EXPONENT = 4;
const POLLING_MAX_INTERVAL = 5 * 60_000;
const NO_TOPICS: RealtimeTopic[] = [];

/**
 * Keep a topic's comments current: re-read on every `topic.commentsChanged` of the topic's
 * resource stream (debounced, so a burst is one read) and whenever the stream (re)opens. The
 * stream is shared with every other view of the topic. While it is not live (no Redis fan-out,
 * reconnecting, or no access) the list polls every 30 s, backing off after failed reads; while it
 * is, the poll is a 5 min safety net. A hidden page neither polls nor reads, and reconciles on
 * return.
 */
export const useTopicCommentEvents = (
  topicId: string | undefined,
  refresh: () => void | Promise<void>,
) => {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const topics = useMemo<RealtimeTopic[]>(
    () =>
      topicId
        ? [{ events: ['topic.commentsChanged'], id: topicId, kind: 'resource', type: 'topic' }]
        : NO_TOPICS,
    [topicId],
  );
  const status = useRealtimeTopicsStatus(topics);
  const statusRef = useRef(status);
  statusRef.current = status;
  const runRefreshRef = useRef<() => Promise<void>>(undefined);
  const scheduleRef = useRef<() => void>(undefined);

  useEffect(() => {
    if (!topicId) return;

    let cancelled = false;
    let failures = 0;
    let refreshing = false;
    let refreshQueued = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const interval = () =>
      liveRefreshInterval(
        statusRef.current,
        Math.min(POLLING_MAX_INTERVAL, TOPIC_COMMENTS_POLL_INTERVAL * 2 ** failures),
      );
    const schedule = () => {
      clearTimeout(pollTimer);
      pollTimer = undefined;
      if (cancelled || !isPageVisible()) return;
      pollTimer = setTimeout(() => void runRefresh(), interval());
    };
    async function runRefresh() {
      if (cancelled || !isPageVisible()) return;
      if (refreshing) {
        refreshQueued = true;
        return;
      }
      refreshing = true;
      try {
        await refreshRef.current();
        failures = 0;
      } catch {
        failures = Math.min(failures + 1, POLLING_MAX_BACKOFF_EXPONENT);
      } finally {
        refreshing = false;
        if (refreshQueued && !cancelled) {
          refreshQueued = false;
          void runRefresh();
        } else {
          schedule();
        }
      }
    }
    runRefreshRef.current = runRefresh;
    scheduleRef.current = schedule;

    const onVisibilityChange = () => {
      if (!isPageVisible()) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
        return;
      }
      void runRefresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    schedule();

    return () => {
      cancelled = true;
      runRefreshRef.current = undefined;
      scheduleRef.current = undefined;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimeout(pollTimer);
    };
  }, [topicId]);

  // The stream going live or down re-times the pending poll.
  useEffect(() => {
    scheduleRef.current?.();
  }, [status]);

  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(debounceRef.current), [topicId]);
  useRealtimeTopics(topics, () => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void runRefreshRef.current?.(), EVENT_DEBOUNCE_INTERVAL);
  });
};
