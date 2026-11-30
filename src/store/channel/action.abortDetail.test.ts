import type { ChannelDetail } from '@lobechat/types';
import { act, cleanup, renderHook } from '@testing-library/react';
import { Activity, createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { channelService, type ChannelViewParams } from '@/services/channel';

import { channelActions } from './action';
import { ChannelDetailAbortedError, fetchChannelDetail } from './detailRequests';

vi.mock('@/libs/swr', async () => {
  const swr = await import('swr');
  return { mutate: swr.mutate, useClientDataSWR: swr.default };
});
vi.mock('@/services/channel', () => ({
  channelService: { detail: vi.fn(), list: vi.fn() },
}));

const detail = (channelId: string): ChannelDetail => ({
  attachments: [],
  channel: {
    canDelete: true,
    createdAt: new Date(),
    id: channelId,
    sequence: 1,
    status: 'active',
    title: channelId,
    workspaceId: null,
  },
  hasMore: false,
  jobs: [],
  members: [],
  messages: [],
  rootMessage: null,
  threads: [],
});

/** Requests answer only when `respond` is called, and reject like the transport on abort. */
const pending: { params: ChannelViewParams; respond: () => void; signal?: AbortSignal }[] = [];
const holdRequests = () =>
  vi.mocked(channelService.detail).mockImplementation(
    (params, signal) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
        pending.push({ params, respond: () => resolve(detail(params.channelId)), signal });
      }),
  );

let visible = true;
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, {
    children: createElement(Activity, { children, mode: visible ? 'visible' : 'hidden' }),
    value: { isOnline: () => true, isVisible: () => true, provider: () => new Map() },
  });
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('Channel view requests on leaving a Channel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const scope = crypto.randomUUID();
    vi.spyOn(cacheScope, 'get').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'use').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(false);
    vi.spyOn(cacheScope, 'canHydrate').mockReturnValue(false);
    channelActions.reset();
    pending.length = 0;
    visible = true;
    holdRequests();
  });
  afterEach(() => {
    cleanup();
    channelActions.reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('aborts only the left Channel’s requests, and the abort is no error to show', async () => {
    const left = renderHook(() => channelActions.useFetchDetail({ channelId: 'left' }), {
      wrapper,
    });
    renderHook(() => channelActions.useFetchDetail({ channelId: 'open' }), { wrapper });
    await tick(0);
    const [leftRequest, openRequest] = pending;
    expect(leftRequest.signal?.aborted).toBe(false);

    await act(async () => channelActions.abortDetailRequests('left'));
    await tick(0);

    expect(leftRequest.signal?.aborted).toBe(true);
    expect(openRequest.signal?.aborted).toBe(false);
    expect(left.result.current.error).toBeUndefined();
  });

  it('asks again once for a view whose request was dropped when it is shown again', async () => {
    const view = renderHook(() => channelActions.useFetchDetail({ channelId: 'left' }), {
      wrapper,
    });
    await tick(0);
    expect(channelService.detail).toHaveBeenCalledTimes(1);

    // The user leaves: the conversation is hidden and its request dropped.
    visible = false;
    view.rerender();
    await act(async () => channelActions.abortDetailRequests('left'));
    await tick(0);

    // Back within SWR's dedupe window, which would otherwise skip the refresh.
    visible = true;
    view.rerender();
    await tick(100);

    expect(channelService.detail).toHaveBeenCalledTimes(2);
    expect(view.result.current.error).toBeUndefined();
    await act(async () => pending[1].respond());
    await tick(0);
    expect(channelService.detail).toHaveBeenCalledTimes(2);
  });

  it('passes other failures through untouched', async () => {
    const failure = new Error('offline');
    vi.mocked(channelService.detail).mockRejectedValueOnce(failure);
    await expect(fetchChannelDetail({ channelId: 'any' })).rejects.toBe(failure);
  });

  it('marks a dropped request so the SWR retry gate does not retry it', async () => {
    const request = fetchChannelDetail({ channelId: 'left' });
    channelActions.abortDetailRequests('left');
    const error = await request.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ChannelDetailAbortedError);
    expect((error as ChannelDetailAbortedError).meta.shouldRetry).toBe(false);
  });
});
