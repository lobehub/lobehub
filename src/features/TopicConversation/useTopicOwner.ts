'use client';

import type { RecentItem } from '@lobechat/types';
import { useEffect, useRef } from 'react';

import { useChatStore } from '@/store/chat';
import { useHomeStore } from '@/store/home';

import { resolveTopicOwner, type TopicOwner, type TopicOwnerRow } from './resolveTopicOwner';

export const findRecentTopic = (
  recentListMap: Record<string, RecentItem[]>,
  topicId: string,
): RecentItem | undefined => {
  for (const items of Object.values(recentListMap)) {
    const item = items.find((row) => row.type === 'topic' && row.id === topicId);
    if (item) return item;
  }
};

export interface TopicOwnerResult {
  error: unknown;
  /** The topic does not exist or the viewer may not see it. */
  missing: boolean;
  owner?: TopicOwner;
  revalidate: () => Promise<unknown>;
}

/** Resolves and keeps fresh the agent (or group) a standalone topic page renders. */
export const useTopicOwner = (
  topicId: string | undefined,
  /** The page's `?agent=`: owns a draft with no topic yet, and bridges its first topic switch. */
  agentHint?: string | null,
): TopicOwnerResult => {
  const detailSync = useChatStore((s) => s.useFetchTopicDetail)(topicId);
  const detail = useChatStore((s) =>
    topicId ? (s.topicDetailMap[topicId] as TopicOwnerRow | undefined) : undefined,
  );
  const recent = useHomeStore((s) =>
    topicId ? findRecentTopic(s.recentListMap, topicId) : undefined,
  );

  // `isValidating` is false both before the first request and after it; only
  // a finished request may call the topic missing.
  const settledRef = useRef<{ fetched: boolean; topicId?: string }>({ fetched: false });
  if (settledRef.current.topicId !== topicId) settledRef.current = { fetched: false, topicId };
  useEffect(() => {
    if (detailSync.isValidating) settledRef.current.fetched = true;
  }, [detailSync.isValidating]);
  const requestFinished = settledRef.current.fetched && !detailSync.isValidating;

  const owner = resolveTopicOwner(detail, recent, agentHint);

  return {
    error: detail ? undefined : detailSync.error,
    // Gone (or hidden from the viewer), or a row with neither an agent nor a group.
    // A page with `?agent=` is a Home send's own new topic: its first detail read can
    // land before the row is readable, and calling it missing would swap the streaming
    // conversation for "not found". Like the agent's own topic URLs, it trusts the route.
    missing: !!topicId && !agentHint && requestFinished && !detailSync.error && (!detail || !owner),
    owner,
    revalidate: detailSync.revalidate,
  };
};

/**
 * The agent a standalone topic renders, read from whatever is already loaded (the topic detail or a
 * Recent row), else the page's `?agent=`. Undefined for group topics, unknown topics, or neither a
 * `topicId` nor a hint.
 */
export const useStandaloneTopicAgentId = (
  topicId: string | undefined,
  agentHint?: string | null,
): string | undefined => {
  const detail = useChatStore((s) =>
    topicId ? (s.topicDetailMap[topicId] as TopicOwnerRow | undefined) : undefined,
  );
  const recent = useHomeStore((s) =>
    topicId ? findRecentTopic(s.recentListMap, topicId) : undefined,
  );
  const owner = resolveTopicOwner(detail, recent, agentHint);

  return owner?.kind === 'agent' ? owner.agentId : undefined;
};
