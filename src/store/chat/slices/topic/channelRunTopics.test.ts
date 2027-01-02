import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTopicsStatus, subscribeRealtimeTopic, subscribeTopicsStatus } from '@/libs/realtime';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { setReplicaLivePort } from '@/libs/replica/live';
import { useClientDataSWR } from '@/libs/swr';
import { useChatStore } from '@/store/chat';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

describe('channel run topics replica', () => {
  beforeEach(() => {
    vi.spyOn(cacheScope, 'use').mockReturnValue(cacheScope.get());
    vi.mocked(useClientDataSWR).mockReturnValue({ isValidating: false, mutate: vi.fn() } as any);
    useChatStore.setState({
      channelRunTopicsMap: {},
      channelRunTopicsReplica: createReplicaState(),
    });
  });

  afterEach(() => {
    setReplicaLivePort({
      getStatus: getTopicsStatus,
      subscribe: subscribeRealtimeTopic,
      subscribeStatus: subscribeTopicsStatus,
    });
    vi.restoreAllMocks();
  });

  it("keeps the idle Channel interval while push is live: notices reach a Channel's members only", () => {
    setReplicaLivePort({
      getStatus: () => 'live',
      subscribe: () => () => {},
      subscribeStatus: () => () => {},
    });
    renderHook(() => useChatStore.getState().useFetchChannelRunTopics('agent-1'));
    const options = vi.mocked(useClientDataSWR).mock.calls.at(-1)?.[2] as {
      refreshInterval?: number;
    };
    expect(options.refreshInterval).toBe(CHANNEL_IDLE_REFRESH_MS);
  });
});
