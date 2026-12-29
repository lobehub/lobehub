import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RealtimeModule from '@/libs/realtime';

import { LIVE_RETRY_INTERVAL_MS, useRevalidateWhileUnlisted } from './useRevalidateWhileUnlisted';

const push = vi.hoisted(() => ({
  handler: undefined as (() => unknown) | undefined,
  status: 'off' as 'connecting' | 'live' | 'off',
  topics: [] as unknown[],
}));

vi.mock('@/libs/realtime', async (importOriginal) => ({
  ...(await importOriginal<typeof RealtimeModule>()),
  useRealtimeTopics: (topics: unknown[], handler: () => unknown) => {
    push.topics = topics;
    push.handler = topics.length > 0 ? handler : undefined;
  },
  useRealtimeTopicsStatus: () => push.status,
}));

describe('useRevalidateWhileUnlisted', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    push.status = 'off';
    vi.useRealTimers();
  });

  it("re-reads when the fresh topic's run starts", () => {
    const revalidate = vi.fn();
    renderHook(() => useRevalidateWhileUnlisted(true, 'tpc_new', revalidate));
    expect(push.topics).toEqual([{ kind: 'operation', topicId: 'tpc_new' }]);
    push.handler?.();
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  it('retries at the slower live cadence while push is live', () => {
    push.status = 'live';
    const revalidate = vi.fn();
    renderHook(() => useRevalidateWhileUnlisted(true, 'tpc_new', revalidate));
    vi.advanceTimersByTime(LIVE_RETRY_INTERVAL_MS - 1);
    expect(revalidate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  /** @example Review: the only refetch ran before the send persisted the topic, so the sidebar never showed it. */
  it('keeps refetching while the fresh topic is unlisted, and stops once it is listed', () => {
    const revalidate = vi.fn();
    const { rerender } = renderHook(
      ({ unlisted }) => useRevalidateWhileUnlisted(unlisted, 'tpc_new', revalidate),
      { initialProps: { unlisted: true } },
    );

    expect(revalidate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4000);
    expect(revalidate).toHaveBeenCalledTimes(3);

    rerender({ unlisted: false });
    vi.advanceTimersByTime(10_000);
    expect(revalidate).toHaveBeenCalledTimes(3);
  });

  it('gives up after a bounded number of retries', () => {
    const revalidate = vi.fn();
    renderHook(() => useRevalidateWhileUnlisted(true, 'tpc_new', revalidate));

    vi.advanceTimersByTime(120_000);
    expect(revalidate).toHaveBeenCalledTimes(16);
  });

  it('does nothing for a listed topic', () => {
    const revalidate = vi.fn();
    renderHook(() => useRevalidateWhileUnlisted(false, 'tpc_old', revalidate));

    vi.advanceTimersByTime(10_000);
    expect(revalidate).not.toHaveBeenCalled();
  });
});
