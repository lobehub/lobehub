import { describe, expect, it } from 'vitest';

import {
  buildTopicPreviewKey,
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

  it('includes topicId and aroundMessageId in the cache key', () => {
    expect(buildTopicPreviewKey({ topicId: 'tpc_1' })).toBe(JSON.stringify(['tpc_1', null]));
    expect(buildTopicPreviewKey({ aroundMessageId: 'msg_9', topicId: 'tpc_1' })).toBe(
      JSON.stringify(['tpc_1', 'msg_9']),
    );
  });
});

describe('selectTopicPreviewView', () => {
  const cached: TopicPreviewCacheEntry = {
    data: samplePayload,
    key: JSON.stringify(['tpc_1', null]),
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
    const nextKey = JSON.stringify(['tpc_2', null]);
    expect(selectTopicPreviewView({ cache: cached, requestKey: nextKey })).toEqual({
      data: undefined,
      error: undefined,
      isLoading: true,
      status: 'loading',
    });
  });

  it('returns error without stale data when a request fails', () => {
    const err = new Error('boom');
    const nextKey = JSON.stringify(['tpc_2', null]);
    expect(selectTopicPreviewView({ cache: cached, error: err, requestKey: nextKey })).toEqual({
      data: undefined,
      error: err,
      isLoading: false,
      status: 'error',
    });
  });
});
