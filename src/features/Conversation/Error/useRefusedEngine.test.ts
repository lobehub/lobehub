import { SWITCH_TO_PREVIOUS_HINT } from '@lobechat/const/harness';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';

import { useRefusedEngine } from './useRefusedEngine';

const storeMock = vi.hoisted(() => ({ context: {} as Record<string, unknown> }));

vi.mock('@/features/Conversation/store', () => ({
  contextSelectors: {
    agentId: (state: typeof storeMock) => state.context.agentId,
    topicId: (state: typeof storeMock) => state.context.topicId,
  },
  useConversationStore: (selector: (state: typeof storeMock) => unknown) => selector(storeMock),
}));

const refused = `The execution service is temporarily unavailable. ${SWITCH_TO_PREVIOUS_HINT}`;
const topicOffered = (harness: 'go-v1' | 'legacy', message?: string) => {
  useChatStore.setState({ topicDetailMap: { t: { id: 't', metadata: { harness } } as never } });
  return renderHook(() => useRefusedEngine(message)).result.current;
};

describe('useRefusedEngine', () => {
  beforeEach(() => {
    storeMock.context = { agentId: 'a', topicId: 't' };
    useAgentStore.setState({ agentMap: { a: {} as never } });
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({
      goAgentGatewayUrl: 'https://go.example',
    } as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('offers the previous engine while the topic stays on the one that refused', () => {
    expect(topicOffered('go-v1', refused)).toBe('t');
  });

  it('treats the error like any other once the topic was switched, or for another reason', () => {
    expect(topicOffered('legacy', refused)).toBeUndefined();
    expect(topicOffered('go-v1', 'The model timed out.')).toBeUndefined();
    expect(topicOffered('go-v1')).toBeUndefined();
  });
});
