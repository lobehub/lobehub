import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createStore } from '../../index';

describe('dismissIdleCacheNotice', () => {
  it('keeps earlier closed notices closed when the user switches back to their cause', () => {
    const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: null } });

    act(() => {
      store.getState().dismissIdleCacheNotice('reply-1:expired');
      store.getState().dismissIdleCacheNotice('reply-1:modelChanged');
    });

    expect(store.getState().dismissedIdleCacheNoticeKeys).toEqual([
      'reply-1:expired',
      'reply-1:modelChanged',
    ]);
  });

  it('remembers only the latest 20 closed notices', () => {
    const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: null } });

    act(() => {
      for (let i = 0; i < 25; i++) store.getState().dismissIdleCacheNotice(`reply-${i}:expired`);
    });

    const keys = store.getState().dismissedIdleCacheNoticeKeys;
    expect(keys).toHaveLength(20);
    expect(keys.at(-1)).toBe('reply-24:expired');
  });
});
