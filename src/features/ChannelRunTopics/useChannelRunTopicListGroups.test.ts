/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalStore } from '@/store/global';

import { useChannelRunTopicListGroups } from './useChannelRunTopicListGroups';

const mocks = vi.hoisted(() => ({ topics: [] as any[], useChannelRunTopics: vi.fn() }));

vi.mock('./useChannelRunTopics', () => ({ useChannelRunTopics: mocks.useChannelRunTopics }));

const topic = (id: string, channelId: string, updatedAt: string) => ({
  channel: { id: channelId, title: channelId },
  id,
  updatedAt,
});

describe('useChannelRunTopicListGroups', () => {
  beforeEach(() => {
    mocks.topics = [
      topic('run-1', 'refunds', '2026-12-02T00:00:00Z'),
      topic('run-2', 'billing', '2026-12-01T00:00:00Z'),
    ];
    mocks.useChannelRunTopics.mockImplementation(() => ({
      error: undefined,
      loading: false,
      retry: vi.fn(),
      topics: mocks.topics,
    }));
    useGlobalStore.setState((s) => ({
      isStatusInit: true,
      status: { ...s.status, expandedChannelRunTopicGroups: undefined },
    }));
  });

  /** @example An owner who picks 「Channel」 sees `# refunds 1`, not every run spilled open. */
  it('starts every Channel group collapsed', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    expect(result.current.groups.map((group) => group.channel.id)).toEqual(['refunds', 'billing']);
    expect(result.current.expandedKeys).toEqual([]);
  });

  /** @example Opening #refunds, reading a run, then coming back keeps #refunds open. */
  it('remembers an opened group', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    act(() => result.current.setExpandedKeys(['refunds']));

    expect(useGlobalStore.getState().status.expandedChannelRunTopicGroups).toEqual({
      billing: false,
      refunds: true,
    });
    expect(result.current.expandedKeys).toEqual(['refunds']);
  });

  it('closes a group again', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    act(() => result.current.setExpandedKeys(['refunds']));
    act(() => result.current.setExpandedKeys([]));

    expect(result.current.expandedKeys).toEqual([]);
  });

  /** @example The Agent has no Channel runs yet; one started later must still appear unprompted. */
  it('keeps the list refreshing while it shows no group or only collapsed ones', () => {
    mocks.topics = [];

    renderHook(() => useChannelRunTopicListGroups('agent-1'));

    // No poll override: the hook keeps its Channel-list refresh interval.
    expect(mocks.useChannelRunTopics).toHaveBeenLastCalledWith('agent-1', true);
  });
});
