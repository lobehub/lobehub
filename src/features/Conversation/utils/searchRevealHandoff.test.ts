import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearSearchRevealHandoff,
  consumeSearchRevealHandoff,
  isTopicSearchPaneActive,
  peekSearchRevealHandoff,
  SEARCH_REVEAL_HANDOFF_TTL_MS,
  setSearchRevealHandoff,
  setTopicSearchPaneActive,
  subscribeSearchRevealHandoff,
  subscribeTopicSearchPaneActive,
} from './searchRevealHandoff';

afterEach(() => {
  clearSearchRevealHandoff();
});

describe('searchRevealHandoff', () => {
  it('stores, notifies, and consumes a handoff once per topic', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSearchRevealHandoff(listener);

    setSearchRevealHandoff(
      { messageId: 'msg_42', openTopicSearch: false, query: '  openssl  ', topicId: 'tpc_1' },
      1000,
    );

    expect(listener).toHaveBeenCalledWith('tpc_1');
    expect(peekSearchRevealHandoff('tpc_1', 2000)).toEqual({
      createdAt: 1000,
      messageId: 'msg_42',
      openTopicSearch: false,
      query: 'openssl',
      topicId: 'tpc_1',
    });

    // Predicate mismatch leaves the handoff untouched for its real consumer.
    expect(
      consumeSearchRevealHandoff('tpc_1', (entry) => Boolean(entry.openTopicSearch), 2000),
    ).toBeUndefined();
    expect(
      consumeSearchRevealHandoff('tpc_1', (entry) => !entry.openTopicSearch, 2000)?.messageId,
    ).toBe('msg_42');
    expect(peekSearchRevealHandoff('tpc_1', 2000)).toBeUndefined();

    unsubscribe();
  });

  it('expires entries older than TTL', () => {
    setSearchRevealHandoff({ openTopicSearch: true, query: 'advisory', topicId: 'tpc_2' }, 1000);
    expect(
      peekSearchRevealHandoff('tpc_2', 1000 + SEARCH_REVEAL_HANDOFF_TTL_MS + 1),
    ).toBeUndefined();
  });

  it('tracks active TopicSearchPane state per topic and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTopicSearchPaneActive(listener);

    setTopicSearchPaneActive('tpc_a', true);
    expect(isTopicSearchPaneActive('tpc_a')).toBe(true);
    expect(isTopicSearchPaneActive('tpc_c')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    setTopicSearchPaneActive('tpc_a', false);
    expect(isTopicSearchPaneActive('tpc_a')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
  });
});
