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

const pollOf = () => mocks.useChannelRunTopics.mock.lastCall![2].poll as (t: any[]) => boolean;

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
  it('starts every Channel group collapsed and does not poll', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    expect(result.current.groups.map((group) => group.channel.id)).toEqual(['refunds', 'billing']);
    expect(result.current.expandedKeys).toEqual([]);
    expect(pollOf()(mocks.topics)).toBe(false);
  });

  /** @example Opening #refunds, reading a run, then coming back keeps #refunds open. */
  it('remembers an opened group and polls while it is open', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    act(() => result.current.setExpandedKeys(['refunds']));

    expect(useGlobalStore.getState().status.expandedChannelRunTopicGroups).toEqual({
      billing: false,
      refunds: true,
    });
    expect(result.current.expandedKeys).toEqual(['refunds']);
    expect(pollOf()(mocks.topics)).toBe(true);
  });

  it('closes a group again, which stops polling', () => {
    const { result } = renderHook(() => useChannelRunTopicListGroups('agent-1'));

    act(() => result.current.setExpandedKeys(['refunds']));
    act(() => result.current.setExpandedKeys([]));

    expect(result.current.expandedKeys).toEqual([]);
    expect(pollOf()(mocks.topics)).toBe(false);
  });
});
