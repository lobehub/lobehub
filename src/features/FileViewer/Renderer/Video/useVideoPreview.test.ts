// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useVideoPreview } from './useVideoPreview';

const reparse = vi.hoisted(() => vi.fn());
vi.mock('@/services/rag', () => ({ ragService: { retryParseFile: reparse } }));
const query = vi.hoisted(() => vi.fn());
vi.mock('@/libs/trpc/client', () => ({
  lambdaQuery: { chunk: { getVideoPreview: { useQuery: query } } },
}));

describe('useVideoPreview', () => {
  it('restarts terminal transcodes once but only refreshes network errors', async () => {
    const refetch = vi.fn().mockResolvedValue({ data: { status: 'pending' } });
    query.mockReturnValue({ data: { status: 'failed' }, refetch });
    const { result, rerender } = renderHook(() => useVideoPreview('lecture'));
    await act(async () => {
      await Promise.all([result.current.retry(), result.current.retry()]);
    });
    expect(reparse).toHaveBeenCalledExactlyOnceWith('lecture');
    expect(refetch).toHaveBeenCalledTimes(1);
    query.mockReturnValue({ data: { status: 'failed' }, error: new Error('offline'), refetch });
    rerender();
    await act(() => result.current.retry());
    expect(reparse).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('polls pending previews, caches only playable URLs and stops polling when ready', () => {
    query.mockReturnValue({ data: { status: 'pending' } });
    const { result, rerender } = renderHook(() => useVideoPreview('file'));
    expect(result.current.pending).toBe(true);
    const { refetchInterval, staleTime } = query.mock.lastCall![1];
    const state = (data: unknown) => ({ state: { data } });
    expect(refetchInterval(state({ status: 'pending' }))).toBeGreaterThan(0);
    expect(refetchInterval(state('ready'))).toBe(false);
    expect(
      refetchInterval({ state: { data: { status: 'pending' }, error: new Error('Denied') } }),
    ).toBe(false);
    expect(staleTime(state(null))).toBe(0);
    expect(staleTime(state('ready'))).toBeGreaterThan(0);
    query.mockReturnValue({ data: 'ready' });
    rerender();
    expect(result.current.url).toBe('ready');
  });
  it('falls back for a missing procedure but does not bypass permission errors', () => {
    query.mockReturnValue({
      error: { data: { code: 'NOT_FOUND' }, message: 'No procedure chunk.getVideoPreview' },
    });
    const { result, rerender } = renderHook(() => useVideoPreview('file'));
    expect(result.current).toMatchObject({ failed: false, url: undefined });
    query.mockReturnValue({ error: { data: { code: 'FORBIDDEN' }, message: 'Denied' } });
    rerender();
    expect(result.current.failed).toBe(true);
  });
  it('attempts one automatic renewal before showing retry', async () => {
    const refetch = vi.fn().mockResolvedValue({ data: 'new' });
    query.mockReturnValue({ data: 'stale', refetch });
    const { result, rerender } = renderHook(() => useVideoPreview('file'));
    const player = { currentTime: 92, paused: true };
    await act(() => result.current.renew(player));
    query.mockReturnValue({ data: 'new', refetch });
    rerender();
    expect(result.current.resume).toMatchObject({ position: 92, paused: true });
    await act(() => result.current.renew(player));
    expect(result.current.failed).toBe(true);
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
