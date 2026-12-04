/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCopilotModel } from './useCopilotModel';

const state = vi.hoisted(() => ({
  selectModel: vi.fn(),
  topicId: null as string | null,
  updateTopicModel: vi.fn(),
}));

vi.mock('@/features/ChatInput/store', () => ({
  useChatInputStore: (selector: (s: object) => unknown) =>
    selector({ agentId: 'agent-id', topicId: state.topicId }),
}));

vi.mock('@/features/ChatInput/hooks/useAgentModelSelection', () => ({
  useAgentModelSelection: () => ({
    canSelectModel: true,
    model: 'agent-model',
    provider: 'agent-provider',
    selectModel: state.selectModel,
  }),
}));

// Store boundary: the real topic selectors run against this state.
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: object) => unknown) =>
    selector({
      topicDataMap: {},
      topicDetailMap: {
        'topic-id': { id: 'topic-id', model: 'topic-model', provider: 'topic-provider' },
      },
      updateTopicModel: state.updateTopicModel,
      useFetchTopicDetail: () => {},
    }),
}));

const picked = { model: 'picked', provider: 'picked-provider' };

beforeEach(() => {
  state.topicId = null;
  vi.clearAllMocks();
});

describe('useCopilotModel', () => {
  it('shows and switches the model the open conversation runs on', async () => {
    state.topicId = 'topic-id';
    const { result } = renderHook(() => useCopilotModel());

    expect(result.current).toMatchObject({ model: 'topic-model', provider: 'topic-provider' });
    await act(() => result.current.switchModel(picked));

    expect(state.updateTopicModel).toHaveBeenCalledWith('topic-id', picked);
    expect(state.selectModel).not.toHaveBeenCalled();
  });

  it('switches the agent selection when the conversation has no topic yet', async () => {
    const { result } = renderHook(() => useCopilotModel());

    expect(result.current).toMatchObject({ model: 'agent-model', provider: 'agent-provider' });
    await act(() => result.current.switchModel(picked));

    expect(state.selectModel).toHaveBeenCalledWith(picked);
    expect(state.updateTopicModel).not.toHaveBeenCalled();
  });
});
