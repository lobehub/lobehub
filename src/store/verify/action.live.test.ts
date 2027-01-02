import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resourceEvents } from '@/libs/realtime';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';

import { useVerifyStore } from './index';
import { ACCEPTANCE_ABSENT_REFRESH_MS, ACCEPTANCE_LIVE_POLL_MS } from './livePolicy';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

const ACCEPTANCE_ID = 'acc-1';
const lastRefreshInterval = () =>
  (vi.mocked(useClientDataSWR).mock.calls.at(-1)?.[2] as { refreshInterval?: number })
    .refreshInterval;
const streamTopics = (subscribe: { mock: { calls: unknown[][] } }) =>
  subscribe.mock.calls.map((call) => call[0]);

describe('verify store live replicas', () => {
  beforeEach(() => {
    vi.spyOn(cacheScope, 'use').mockReturnValue(cacheScope.get());
    vi.mocked(useClientDataSWR).mockReturnValue({ isValidating: false, mutate: vi.fn() } as any);
    useVerifyStore.setState({
      acceptanceBundleMap: {},
      acceptanceBundleReplica: createReplicaState(),
      acceptanceBySubjectMap: {},
      acceptanceBySubjectReplica: createReplicaState(),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('polls a moving round every 5s and hears its status stream', () => {
    const subscribe = vi.spyOn(resourceEvents, 'subscribe').mockReturnValue(() => {});
    useVerifyStore.setState({
      acceptanceBundleMap: { [ACCEPTANCE_ID]: { acceptance: { status: 'verifying' } } },
    } as never);
    renderHook(() => useVerifyStore.getState().useFetchAcceptanceBundle(ACCEPTANCE_ID));

    expect(lastRefreshInterval()).toBe(ACCEPTANCE_LIVE_POLL_MS);
    expect(streamTopics(subscribe)).toEqual([
      expect.objectContaining({ id: ACCEPTANCE_ID, kind: 'resource', type: 'acceptance' }),
    ]);
  });

  it('stops polling a settled round but still hears its stream', () => {
    const subscribe = vi.spyOn(resourceEvents, 'subscribe').mockReturnValue(() => {});
    useVerifyStore.setState({
      acceptanceBundleMap: { [ACCEPTANCE_ID]: { acceptance: { status: 'accepted' } } },
    } as never);
    renderHook(() => useVerifyStore.getState().useFetchAcceptanceBundle(ACCEPTANCE_ID));

    expect(lastRefreshInterval()).toBe(0);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('neither polls nor opens a stream for a detail row (live: false)', () => {
    const subscribe = vi.spyOn(resourceEvents, 'subscribe').mockReturnValue(() => {});
    useVerifyStore.setState({
      acceptanceBundleMap: { [ACCEPTANCE_ID]: { acceptance: { status: 'verifying' } } },
    } as never);
    renderHook(() =>
      useVerifyStore.getState().useFetchAcceptanceBundle(ACCEPTANCE_ID, { live: false }),
    );

    expect(lastRefreshInterval()).toBe(0);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('looks for a missing subject acceptance once a minute, without a stream', () => {
    const subscribe = vi.spyOn(resourceEvents, 'subscribe').mockReturnValue(() => {});
    renderHook(() => useVerifyStore.getState().useFetchAcceptanceBySubject('task', 'task-1'));

    expect(lastRefreshInterval()).toBe(ACCEPTANCE_ABSENT_REFRESH_MS);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("hears an attached acceptance's stream and polls it while it moves", () => {
    const subscribe = vi.spyOn(resourceEvents, 'subscribe').mockReturnValue(() => {});
    useVerifyStore.setState({
      acceptanceBySubjectMap: { 'task:task-1': { id: ACCEPTANCE_ID, status: 'delivered' } },
    } as never);
    renderHook(() => useVerifyStore.getState().useFetchAcceptanceBySubject('task', 'task-1'));

    expect(lastRefreshInterval()).toBe(ACCEPTANCE_LIVE_POLL_MS);
    expect(streamTopics(subscribe)).toEqual([expect.objectContaining({ id: ACCEPTANCE_ID })]);
  });
});
