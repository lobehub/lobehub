import { describe, expect, it } from 'vitest';

import {
  buildTopicPreviewKey,
  resolveTopicPreviewCache,
  selectTopicPreviewView,
  type TopicPreviewCacheEntry,
  type TopicPreviewPayload,
} from './useTopicPreview';

const samplePayload: TopicPreviewPayload = {
  hasEarlier: false,
  hasLater: false,
  items: [
    {
      agentId: 'agt_1',
      content: 'hello',
      createdAt: new Date('2026-12-20T00:00:00.000Z'),
      id: 'msg_1',
      role: 'user',
    },
  ],
  matchedMessageId: null,
  topic: {
    agentId: 'agt_1',
    groupId: null,
    id: 'tpc_1',
    title: 'Topic 1',
    updatedAt: new Date('2026-12-20T00:00:00.000Z'),
  },
  total: 1,
};

describe('buildTopicPreviewKey', () => {
  it('returns null when topicId is missing', () => {
    expect(buildTopicPreviewKey(undefined)).toBeNull();
    expect(buildTopicPreviewKey({ topicId: '' })).toBeNull();
  });

  it('includes topicId, aroundMessageId, and highlightQuery only when matched', () => {
    expect(buildTopicPreviewKey({ highlightQuery: 'ignored', topicId: 'tpc_1' })).toBe(
      JSON.stringify(['tpc_1', null, null]),
    );
    expect(
      buildTopicPreviewKey({
        aroundMessageId: 'msg_9',
        highlightQuery: '  needle  ',
        topicId: 'tpc_1',
      }),
    ).toBe(JSON.stringify(['tpc_1', 'msg_9', 'needle']));
    expect(buildTopicPreviewKey({ aroundMessageId: 'msg_9', topicId: 'tpc_1' })).toBe(
      JSON.stringify(['tpc_1', 'msg_9', null]),
    );
  });
});

describe('resolveTopicPreviewCache', () => {
  const keyA = JSON.stringify(['tpc_1', null, null]);
  const keyB = JSON.stringify(['tpc_2', null, null]);
  const keyNull = JSON.stringify(['tpc_missing', null, null]);
  const swrA: TopicPreviewCacheEntry = { data: samplePayload, key: keyA };

  it('returns session-cached data immediately while debounce lags on a revisited topic', () => {
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyA, samplePayload]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyB,
        immediateKey: keyA,
        sessionCache,
        swrData: undefined,
      }),
    ).toEqual(swrA);
  });

  it('preserves cached null payloads for deleted/unavailable topics', () => {
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyNull, null]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyB,
        immediateKey: keyNull,
        sessionCache,
        swrData: undefined,
      }),
    ).toEqual({ data: null, key: keyNull });
  });

  it('prefers live SWR data once debounce catches up', () => {
    const stalePayload: TopicPreviewPayload = { ...samplePayload!, total: 0 };
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyA, stalePayload]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyA,
        immediateKey: keyA,
        sessionCache,
        swrData: swrA,
      }),
    ).toBe(swrA);
  });
});

describe('selectTopicPreviewView', () => {
  const cached: TopicPreviewCacheEntry = {
    data: samplePayload,
    key: JSON.stringify(['tpc_1', null, null]),
  };

  it('returns idle when requestKey is null', () => {
    expect(selectTopicPreviewView({ cache: cached, requestKey: null })).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      status: 'idle',
    });
  });

  it('returns ready when cache key matches requestKey', () => {
    expect(selectTopicPreviewView({ cache: cached, requestKey: cached.key })).toEqual({
      data: samplePayload,
      error: undefined,
      isLoading: false,
      status: 'ready',
    });
  });

  it('returns loading instead of stale messages when requestKey changes', () => {
    const nextKey = JSON.stringify(['tpc_2', null, null]);
    expect(selectTopicPreviewView({ cache: cached, requestKey: nextKey })).toEqual({
      data: undefined,
      error: undefined,
      isLoading: true,
      status: 'loading',
    });
  });

  it('returns error without stale data when a request fails', () => {
    const err = new Error('boom');
    const nextKey = JSON.stringify(['tpc_2', null, null]);
    expect(selectTopicPreviewView({ cache: cached, error: err, requestKey: nextKey })).toEqual({
      data: undefined,
      error: err,
      isLoading: false,
      status: 'error',
    });
  });
});
