import { createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getOrCreateTabRouter,
  resetTabRouterManager,
} from '@/features/Electron/TabHost/tabRouterManager';
import { initialState as initialChatState } from '@/store/chat/initialState';
import { useChatStore } from '@/store/chat/store';
import { useElectronStore } from '@/store/electron';
import { useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import { resolveActiveConversationCoordinate } from './coordinate';
import { subscribeActiveConversationNavigation } from './navigation';
import { projectActiveConversationCoordinate } from './projectCoordinate';

vi.mock('@/features/Electron/navigation/appNavigate', () => ({ appNavigate: vi.fn() }));

describe('active conversation navigation', () => {
  beforeEach(() => {
    useChatStore.setState(
      {
        ...initialChatState,
        activeAgentId: 'agent-a',
        activeThreadId: 'thread-a',
        activeTopicId: 'topic-a',
      },
      false,
    );
    useProjectDirectoryStore.setState({ projectTopicsMap: {} }, false);
  });

  afterEach(() => {
    resetTabRouterManager();
    useElectronStore.setState({ activeTabId: null });
  });

  const seedActiveTabRouter = (url: string) => {
    useElectronStore.setState({ activeTabId: 't1' });
    getOrCreateTabRouter('t1', url, (initialUrl) =>
      createMemoryRouter([{ element: null, path: '*' }], { initialEntries: [initialUrl] }),
    );
  };

  it('ignores a topic change made after the tab router has already left the conversation', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a', topicId: 'topic-a' },
      resolvedAgentId: 'agent-a',
      url: '/agent/agent-a/topic-a',
    });
    seedActiveTabRouter('/page/doc-1');
    const navigate = vi.fn();
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeTopicId: null as any }, false);

    expect(navigate).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('rewrites the url when the tab router is still on the conversation', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a', topicId: 'topic-a' },
      resolvedAgentId: 'agent-a',
      url: '/agent/agent-a/topic-a?thread=thread-a',
    });
    seedActiveTabRouter('/agent/agent-a/topic-a?thread=thread-a');
    const navigate = vi.fn();
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeThreadId: undefined, activeTopicId: null as any }, false);

    expect(navigate).toHaveBeenCalledWith('/agent/agent-a', { replace: true });
    unsubscribe();
  });

  it('turns one atomic topic and thread store change into one active-tab navigation', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a', topicId: 'topic-a' },
      resolvedAgentId: 'agent-a',
      url: '/team/agent/agent-a/topic-a?thread=thread-a&mode=single',
    });
    const navigate = vi.fn();
    projectActiveConversationCoordinate(coordinate);
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeThreadId: undefined, activeTopicId: 'topic-b' }, false);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/team/agent/agent-a/topic-b?mode=single', {
      replace: true,
    });
    unsubscribe();
  });

  it('restores the routed topic after a scoped store reset without navigating', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a', topicId: 'topic-a' },
      resolvedAgentId: 'agent-a',
      url: '/agent/agent-a/topic-a',
    });
    const navigate = vi.fn();
    projectActiveConversationCoordinate(coordinate);
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeTopicId: undefined }, false);

    expect(useChatStore.getState().activeTopicId).toBe('topic-a');
    expect(navigate).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('does not convert a global topic change into navigation from an agent subpage', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a' },
      resolvedAgentId: 'agent-a',
      url: '/agent/agent-a/profile',
    });
    const navigate = vi.fn();
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeTopicId: 'topic-b' }, false);

    expect(navigate).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('rewrites the project conversation url when the active topic changes', () => {
    useProjectDirectoryStore.setState(
      { projectTopicsMap: { prj_1: [{ agentId: 'agent-a', id: 'tpc_1' } as any] } },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1', topicId: 'tpc_1' },
      url: '/project/prj_1/topic/tpc_1',
    });
    const navigate = vi.fn();
    projectActiveConversationCoordinate(coordinate);
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeTopicId: 'tpc_2' }, false);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/project/prj_1/topic/tpc_2', { replace: true });
    unsubscribe();
  });

  it('moves a standalone topic page to the topic the store switched to', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { topicId: 'tpc_1' },
      topicAgentId: 'agent-a',
      url: '/topic/tpc_1',
    });
    const navigate = vi.fn();
    projectActiveConversationCoordinate(coordinate);
    const unsubscribe = subscribeActiveConversationNavigation(() => coordinate, navigate);

    useChatStore.setState({ activeTopicId: 'tpc_2' }, false);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/topic/tpc_2', { replace: true });
    unsubscribe();
  });
});
