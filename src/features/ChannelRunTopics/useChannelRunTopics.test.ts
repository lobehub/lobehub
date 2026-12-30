/**
 * @vitest-environment happy-dom
 */
import type { ChannelRunTopic } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchChannelRunTopics: vi.fn<(agentId: string) => Promise<ChannelRunTopic[]>>(),
}));

vi.mock('@/business/client/channel/channelRunTopics', () => ({
  fetchChannelRunTopic: vi.fn(),
  fetchChannelRunTopics: mocks.fetchChannelRunTopics,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => undefined,
  useActiveWorkspaceId: () => null,
}));

const { useChannelRunTopics } = await import('./useChannelRunTopics');
const { realtimeHub } = await import('@/libs/realtime');

const runTopic = (id: string): ChannelRunTopic =>
  ({
    channel: { id: 'chn-1', projectId: null, title: 'general' },
    createdAt: new Date('2026-12-01T00:00:00Z'),
    id,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  }) as ChannelRunTopic;

describe('useChannelRunTopics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchChannelRunTopics.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-reads the list when a Channel announces a change', async () => {
    mocks.fetchChannelRunTopics.mockResolvedValue([runTopic('run-1')]);
    const subscribe = vi.spyOn(realtimeHub, 'subscribe');
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SWRConfig, { value: { provider: () => new Map() } }, children);

    renderHook(() => useChannelRunTopics('agent-2', true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    const calls = mocks.fetchChannelRunTopics.mock.calls.length;
    const listening = subscribe.mock.calls.find(([topic]) => topic.kind === 'channel');
    expect(listening?.[0]).toEqual({ kind: 'channel' });
    await act(async () => {
      listening![1]({ channelId: 'chn-1', kind: 'channel' });
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.fetchChannelRunTopics.mock.calls.length).toBeGreaterThan(calls);
  });

  it('dedupes staggered mounts for the same agent while still allowing explicit retry', async () => {
    mocks.fetchChannelRunTopics.mockResolvedValue([runTopic('run-1')]);

    const sharedCache = new Map();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SWRConfig, { value: { provider: () => sharedCache } }, children);

    const first = renderHook(() => useChannelRunTopics('agent-1', true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(first.result.current.topics).toHaveLength(1);
    expect(mocks.fetchChannelRunTopics).toHaveBeenCalledTimes(1);

    // Flush past a 0ms dedupe cleanup and mount a second sidebar reader (e.g.
    // GroupedAccordion after topic hydration, or re-expanding Topics); advance
    // again so any deferred rAF soft-revalidation would run if deduping were off.
    const second = renderHook(() => useChannelRunTopics('agent-1', true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(second.result.current.topics).toHaveLength(1);
    expect(mocks.fetchChannelRunTopics).toHaveBeenCalledTimes(1);

    // Manual retry bypasses the dedupe window.
    await act(async () => {
      first.result.current.retry();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.fetchChannelRunTopics).toHaveBeenCalledTimes(2);
  });
});
