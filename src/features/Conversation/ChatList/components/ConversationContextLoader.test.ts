import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useConversationContextSync } from './ConversationContextLoader';

const mocks = vi.hoisted(() => ({
  context: {} as Record<string, unknown>,
  useFetchAgentConfig: vi.fn(),
  useFetchDocuments: vi.fn(),
}));

vi.mock('../../store', () => ({
  useConversationStore: (selector: (s: { context: Record<string, unknown> }) => unknown) =>
    selector({ context: mocks.context }),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: object) => unknown) =>
    selector({ useFetchAgentConfig: mocks.useFetchAgentConfig }),
}));
vi.mock('@/store/notebook', () => ({
  useNotebookStore: (selector: (s: object) => unknown) =>
    selector({ useFetchDocuments: mocks.useFetchDocuments }),
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: () => unknown) => selector(),
}));
vi.mock('@/store/user/selectors', () => ({
  authSelectors: { isLogin: () => true },
}));

describe('useConversationContextSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts the agent config and notebook syncs for the topic', () => {
    mocks.context = { agentId: 'agt_1', threadId: null, topicId: 'tpc_1' };

    renderHook(() => useConversationContextSync());

    expect(mocks.useFetchAgentConfig).toHaveBeenCalledWith(true, 'agt_1');
    expect(mocks.useFetchDocuments).toHaveBeenCalledWith('tpc_1');
  });

  it('skips owner-scoped syncs on an agent share page', () => {
    mocks.context = { agentId: 'agt_1', agentShareId: 'shr_1', threadId: null, topicId: 'tpc_1' };

    renderHook(() => useConversationContextSync());

    expect(mocks.useFetchAgentConfig).toHaveBeenCalledWith(false, 'agt_1');
    expect(mocks.useFetchDocuments).toHaveBeenCalledWith(undefined);
  });

  it('skips the notebook but keeps agent config on a topic share page', () => {
    mocks.context = { agentId: 'agt_1', threadId: null, topicId: 'tpc_1', topicShareId: 'shr_1' };

    renderHook(() => useConversationContextSync());

    expect(mocks.useFetchAgentConfig).toHaveBeenCalledWith(true, 'agt_1');
    expect(mocks.useFetchDocuments).toHaveBeenCalledWith(undefined);
  });
});
