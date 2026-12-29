import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';

import { useLoopBinding } from './useLoopBinding';

const onGo = { chatConfig: { newTopicHarness: 'go-v1' } } as never;
const bound = (goAgentGatewayUrl?: string) => {
  vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({ goAgentGatewayUrl } as never);
  useAgentStore.setState({ agentMap: { a: onGo } });
  useChatStore.setState({
    topicDetailMap: { t: { id: 't', metadata: { harness: 'go-v1' } } as never },
  });
  return [
    renderHook(() => useLoopBinding('a', 't')).result.current,
    renderHook(() => useLoopBinding('a', null)).result.current,
  ];
};

describe('useLoopBinding', () => {
  afterEach(() => vi.restoreAllMocks());

  it('follows the marks of a topic and an agent only where Go is deployed', () => {
    expect(bound('https://go.example')).toEqual([true, true]);
    expect(bound()).toEqual([false, false]);
  });
});
