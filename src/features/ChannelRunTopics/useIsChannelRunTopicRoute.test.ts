import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { rememberChannelRunTopics } from './knownChannelRunTopics';
import { useIsChannelRunTopicRoute } from './useIsChannelRunTopicRoute';

const mocks = vi.hoisted(() => ({
  channelsEnabled: true,
  detail: undefined as unknown,
  topicId: 'tpc_1' as string | undefined,
  topics: undefined as Array<{ id: string; trigger?: string }> | undefined,
  useChannelRunTopic: vi.fn(),
}));

vi.mock('react-router', () => ({ useParams: () => ({ topicId: mocks.topicId }) }));
vi.mock('@/hooks/useChannelsEnabled', () => ({ useChannelsEnabled: () => mocks.channelsEnabled }));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    getTopicById: (id: string) => () => mocks.topics?.find((topic) => topic.id === id),
    isUndefinedTopics: () => !mocks.topics,
  },
}));
vi.mock('./useChannelRunTopics', () => ({
  useChannelRunTopic: (topicId: string | undefined) => {
    mocks.useChannelRunTopic(topicId);
    return { data: topicId ? mocks.detail : undefined };
  },
}));

describe('useIsChannelRunTopicRoute', () => {
  beforeEach(() => {
    mocks.channelsEnabled = true;
    mocks.detail = undefined;
    mocks.topicId = 'tpc_1';
    mocks.topics = undefined;
    mocks.useChannelRunTopic.mockClear();
  });

  it('treats a loaded topic of its own as a regular topic without asking', () => {
    mocks.topics = [{ id: 'tpc_1', trigger: 'chat' }];
    const { result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(result.current).toBe(false);
    expect(mocks.useChannelRunTopic).toHaveBeenLastCalledWith(undefined);
  });

  it('treats a loaded Channel-triggered topic as a Channel run', () => {
    mocks.topics = [{ id: 'tpc_1', trigger: 'channel' }];
    const { result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(result.current).toBe(true);
  });

  it('opens a run already listed this session at once, before the topic list loads', () => {
    mocks.topicId = 'tpc_listed';
    rememberChannelRunTopics([{ id: 'tpc_listed' }]);
    const { result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(result.current).toBe(true);
    expect(mocks.useChannelRunTopic).toHaveBeenLastCalledWith(undefined);
  });

  it('waits for the topic list before asking about an unknown topic', () => {
    const { result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(result.current).toBe(false);
    expect(mocks.useChannelRunTopic).toHaveBeenLastCalledWith(undefined);
  });

  it('asks once the list lacks the topic, and shows it as a run when it is one', () => {
    mocks.topics = [];
    const { rerender, result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(mocks.useChannelRunTopic).toHaveBeenLastCalledWith('tpc_1');
    expect(result.current).toBe(false);

    mocks.detail = { messages: [], topic: { id: 'tpc_1' } };
    rerender();
    expect(result.current).toBe(true);
  });

  it('never treats a topic as a run while Channels are off', () => {
    mocks.channelsEnabled = false;
    mocks.topics = [];
    rememberChannelRunTopics([{ id: 'tpc_1' }]);
    const { result } = renderHook(() => useIsChannelRunTopicRoute());

    expect(result.current).toBe(false);
    expect(mocks.useChannelRunTopic).toHaveBeenLastCalledWith(undefined);
  });
});
