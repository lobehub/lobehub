import type { ChannelDetail } from '@lobechat/types';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { realtimeHub } from '@/libs/realtime';
import { cacheScope } from '@/libs/replica';
import { channelService } from '@/services/channel';
import { useUserStore } from '@/store/user';

import {
  CHANNEL_ACTIVE_REFRESH_MS,
  CHANNEL_LIVE_ACTIVE_REFRESH_MS,
  channelActions,
} from './action';

const mux = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const fake = {
    connect: async () => {},
    emit: (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((l) => l(...args)),
    isUnavailable: false,
    on: (event: string, listener: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return () => listeners.get(event)!.delete(listener);
    },
    reset: () => listeners.clear(),
    status: 'connected' as string,
  };
  return fake;
});

vi.mock('@/libs/swr', async () => {
  const swr = await import('swr');
  return { mutate: swr.mutate, useClientDataSWR: swr.default };
});
vi.mock('@/services/channel', () => ({
  channelService: { detail: vi.fn(), list: vi.fn() },
}));
vi.mock('@/helpers/gatewayProtocol', () => ({ canUseGatewayProtocolV2: () => true }));
vi.mock('@/helpers/gatewayMode', () => ({
  getGatewayServerConfig: () => ({ agentGatewayUrl: 'https://gateway.test' }),
}));
vi.mock('@/store/chat/slices/agentRun/actions/transports/gateway/muxRegistry', () => ({
  getGatewayMux: () => mux,
  isGatewayMuxUnavailable: () => false,
  markGatewayMuxUnavailable: () => {},
  onGatewayMuxRegistryReset: () => () => {},
}));

const params = { channelId: 'channel', threadId: null };
const runningJob = {
  blockedCode: null,
  canStop: true,
  errorMessage: null,
  id: 'job',
  memberId: 'pi',
  messageId: 'message',
  publicationRevoked: false,
  status: 'running',
  threadId: null,
  writerHeld: true,
} as const;
const detail = (patch: Partial<ChannelDetail> = {}): ChannelDetail => ({
  attachments: [],
  channel: {
    canDelete: true,
    createdAt: new Date(),
    id: 'channel',
    sequence: 1,
    status: 'active',
    title: 'Channel',
    workspaceId: null,
  },
  hasMore: false,
  jobs: [],
  members: [],
  messages: [],
  rootMessage: null,
  threads: [],
  ...patch,
});
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, {
    children,
    value: {
      dedupingInterval: 0,
      isOnline: () => true,
      isVisible: () => true,
      provider: () => new Map(),
    },
  });
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('Channel refresh while gateway push is live', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mux.reset();
    mux.status = 'connected';
    useUserStore.setState({ isSignedIn: true, isUserStateInit: true });
    realtimeHub.reset();
    const scope = crypto.randomUUID();
    vi.spyOn(cacheScope, 'get').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'use').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(false);
    vi.spyOn(cacheScope, 'canHydrate').mockReturnValue(false);
    channelActions.reset();
    vi.mocked(channelService.detail).mockResolvedValue(detail({ jobs: [runningJob] }));
    vi.mocked(channelService.list).mockResolvedValue([]);
  });
  afterEach(() => {
    cleanup();
    channelActions.reset();
    realtimeHub.reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  // Regression: a reply in progress polled the view every 3s even though the gateway already
  // pushed every change of it.
  it('relaxes the in-progress poll and re-reads on a change notice instead', async () => {
    renderHook(() => channelActions.useFetchDetail(params), { wrapper });
    await tick(0);
    expect(realtimeHub.status).toBe('live');
    const afterMount = vi.mocked(channelService.detail).mock.calls.length;

    await tick(CHANNEL_ACTIVE_REFRESH_MS * 3);
    expect(vi.mocked(channelService.detail).mock.calls.length).toBe(afterMount);

    await act(async () => {
      mux.emit('channel_changed', { channelId: 'channel', type: 'channel_changed' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.mocked(channelService.detail).mock.calls.length).toBe(afterMount + 1);
    expect(channelService.list).toHaveBeenCalledTimes(1);

    // A notice for another Channel leaves this view alone.
    await act(async () => {
      mux.emit('channel_changed', { channelId: 'other', type: 'channel_changed' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.mocked(channelService.detail).mock.calls.length).toBe(afterMount + 1);

    // The safety net still runs.
    await tick(CHANNEL_LIVE_ACTIVE_REFRESH_MS);
    expect(vi.mocked(channelService.detail).mock.calls.length).toBeGreaterThan(afterMount + 1);
  });

  it('falls back to the in-progress poll while the socket is down', async () => {
    renderHook(() => channelActions.useFetchDetail(params), { wrapper });
    await tick(0);
    await act(async () => {
      mux.status = 'disconnected';
      mux.emit('status_changed', 'disconnected');
    });
    expect(realtimeHub.status).toBe('connecting');
    const before = vi.mocked(channelService.detail).mock.calls.length;

    await tick(CHANNEL_ACTIVE_REFRESH_MS * 2);
    expect(vi.mocked(channelService.detail).mock.calls.length).toBeGreaterThan(before);
  });

  it('re-reads the list on reconnect', async () => {
    renderHook(() => channelActions.useFetchList(), { wrapper });
    await tick(0);
    const afterMount = vi.mocked(channelService.list).mock.calls.length;

    await act(async () => {
      mux.status = 'disconnected';
      mux.emit('status_changed', 'disconnected');
      mux.status = 'connected';
      mux.emit('status_changed', 'connected');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.mocked(channelService.list).mock.calls.length).toBe(afterMount + 1);
  });
});
