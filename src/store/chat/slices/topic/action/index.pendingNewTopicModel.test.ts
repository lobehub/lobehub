import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useChatStore } from '../../../store';

const carried = { agentId: 'agent-1', model: 'gemini-4-argon', provider: 'lobehub' };

/**
 * "Start a new conversation" from the cache notice carries the switched-to model into the blank
 * conversation. It describes only that blank conversation, so leaving it must drop it.
 */
describe('pendingNewTopicModel', () => {
  beforeEach(() => {
    useChatStore.setState({ pendingNewTopicModel: carried });
  });

  it('stages and clears the carried model', () => {
    act(() => useChatStore.getState().setPendingNewTopicModel());
    expect(useChatStore.getState().pendingNewTopicModel).toBeUndefined();

    act(() => useChatStore.getState().setPendingNewTopicModel(carried));
    expect(useChatStore.getState().pendingNewTopicModel).toEqual(carried);
  });

  it('drops the carried model once the user opens an existing topic', async () => {
    await act(() => useChatStore.getState().switchTopic('topic-1', { skipRefreshMessage: true }));

    expect(useChatStore.getState().pendingNewTopicModel).toBeUndefined();
  });

  it('keeps the carried model while the blank conversation stays open', async () => {
    await act(() => useChatStore.getState().switchTopic(null, { skipRefreshMessage: true }));

    expect(useChatStore.getState().pendingNewTopicModel).toEqual(carried);
  });

  it('drops the carried model when a project draft of the same agent opens', () => {
    act(() =>
      useChatStore.getState().setPendingNewTopicDirectory({ agentId: 'agent-1', projectId: 'p-1' }),
    );

    expect(useChatStore.getState().pendingNewTopicModel).toBeUndefined();
  });
});
