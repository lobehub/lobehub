/**
 * @vitest-environment happy-dom
 */
import { INBOX_SESSION_ID } from '@lobechat/const';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { initialState as initialChatState } from '@/store/chat/initialState';
import { PortalViewType } from '@/store/chat/slices/portal/initialState';
import { useChatStore } from '@/store/chat/store';

import AgentIdSync from './AgentIdSync';

const useParamsMock = vi.hoisted(() => vi.fn());
const useSearchParamsMock = vi.hoisted(() => vi.fn());
const useNavigateMock = vi.hoisted(() => vi.fn());
const useLocationMock = vi.hoisted(() => vi.fn());
const useInitAgentConfigMock = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useInitAgentConfig', () => ({
  useInitAgentConfig: useInitAgentConfigMock,
}));

vi.mock('react-router', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = (await vi.importActual('react-router')) as typeof import('react-router');

  return {
    ...actual,
    useLocation: useLocationMock,
    useNavigate: () => useNavigateMock,
    useParams: useParamsMock,
    useSearchParams: useSearchParamsMock,
  };
});

describe('AgentIdSync', () => {
  beforeEach(() => {
    useParamsMock.mockReset();
    useSearchParamsMock.mockReset();
    useNavigateMock.mockReset();
    useLocationMock.mockReset();
    useInitAgentConfigMock.mockReset();
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-1' });

    useChatStore.setState(
      {
        ...initialChatState,
        activeAgentId: 'agent-1',
        activeTopicId: 'topic-1',
        portalStack: [{ type: PortalViewType.Home }],
        showPortal: true,
      },
      false,
    );
  });

  it('hydrates the agent resolved from the current route', () => {
    useParamsMock.mockReturnValue({ aid: 'agent-2' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    render(<AgentIdSync />);

    expect(useInitAgentConfigMock).toHaveBeenCalledWith('agent-2');
  });

  it('clears portal state when switching to another agent without a topic in the URL', () => {
    useParamsMock.mockReturnValue({ aid: 'agent-1' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    const { rerender } = render(<AgentIdSync />);

    expect(useChatStore.getState().showPortal).toBe(true);

    useParamsMock.mockReturnValue({ aid: 'agent-2' });
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-2' });
    rerender(<AgentIdSync />);

    expect(useChatStore.getState().activeTopicId).toBeNull();
    expect(useChatStore.getState().portalStack).toEqual([]);
    expect(useChatStore.getState().showPortal).toBe(false);
  });

  it('still clears portal state when the destination URL already has a topic', () => {
    useParamsMock.mockReturnValue({ aid: 'agent-1' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams('topic=topic-2'), vi.fn()]);

    const { rerender } = render(<AgentIdSync />);

    useParamsMock.mockReturnValue({ aid: 'agent-2' });
    useLocationMock.mockReturnValue({ pathname: '/agent/agent-2' });
    rerender(<AgentIdSync />);

    expect(useChatStore.getState().portalStack).toEqual([]);
    expect(useChatStore.getState().showPortal).toBe(false);
    expect(useChatStore.getState().activeTopicId).toBe('topic-1');
  });

  it('preserves the active topic when the destination route carries a topic path segment', () => {
    useParamsMock.mockReturnValue({ aid: 'agent-1', topicId: 'topic-1' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    const { rerender } = render(<AgentIdSync />);

    useParamsMock.mockReturnValue({ aid: 'agent-2', topicId: 'topic-2' });
    rerender(<AgentIdSync />);

    expect(useChatStore.getState().portalStack).toEqual([]);
    expect(useChatStore.getState().showPortal).toBe(false);
    expect(useChatStore.getState().activeTopicId).toBe('topic-1');
  });

  it('redirects workspace-prefixed /<slug>/agent/inbox without duplicating the workspace prefix as a suffix', () => {
    useAgentStore.setState(
      {
        builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      },
      false,
    );
    useParamsMock.mockReturnValue({ aid: INBOX_SESSION_ID });
    useLocationMock.mockReturnValue({ hash: '', pathname: '/acme/agent/inbox' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams('message=hello+mcp'), vi.fn()]);

    render(<AgentIdSync />);

    expect(useNavigateMock).toHaveBeenCalledWith('/agent/agt_inbox?message=hello+mcp', {
      replace: true,
    });
  });

  it('preserves child topic path, query string, and hash on workspace-prefixed slug redirect', () => {
    useAgentStore.setState(
      {
        builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      },
      false,
    );
    useParamsMock.mockReturnValue({ aid: INBOX_SESSION_ID, topicId: 'topic_1' });
    useLocationMock.mockReturnValue({ hash: '#msg_2', pathname: '/acme/agent/inbox/topic_1' });
    useSearchParamsMock.mockReturnValue([new URLSearchParams('message=hi'), vi.fn()]);

    render(<AgentIdSync />);

    expect(useNavigateMock).toHaveBeenCalledWith('/agent/agt_inbox/topic_1?message=hi#msg_2', {
      replace: true,
    });
  });

  it('preserves child path and hash when the workspace slug redirect has a percent-encoded aid segment', () => {
    useAgentStore.setState(
      {
        builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      },
      false,
    );
    useParamsMock.mockReturnValue({ aid: INBOX_SESSION_ID, topicId: 'topic_123' });
    useLocationMock.mockReturnValue({
      hash: '#msg_1',
      pathname: '/acme-team/agent/%69nbox/topic_123',
    });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    render(<AgentIdSync />);

    expect(useNavigateMock).toHaveBeenCalledWith('/agent/agt_inbox/topic_123#msg_1', {
      replace: true,
    });
  });

  it('preserves child path when the agent route segment uses different casing', () => {
    useAgentStore.setState(
      {
        builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      },
      false,
    );
    useParamsMock.mockReturnValue({ aid: INBOX_SESSION_ID, topicId: 'topic_123' });
    useLocationMock.mockReturnValue({
      hash: '',
      pathname: '/acme-team/AGENT/inbox/topic_123',
    });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    render(<AgentIdSync />);

    expect(useNavigateMock).toHaveBeenCalledWith('/agent/agt_inbox/topic_123', {
      replace: true,
    });
  });

  it('handles a workspace slug literally named agent without losing the child path', () => {
    useAgentStore.setState(
      {
        builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agt_inbox' },
      },
      false,
    );
    useParamsMock.mockReturnValue({ aid: INBOX_SESSION_ID, topicId: 'topic_123' });
    useLocationMock.mockReturnValue({
      hash: '',
      pathname: '/agent/agent/inbox/topic_123',
    });
    useSearchParamsMock.mockReturnValue([new URLSearchParams(''), vi.fn()]);

    render(<AgentIdSync />);

    expect(useNavigateMock).toHaveBeenCalledWith('/agent/agt_inbox/topic_123', {
      replace: true,
    });
  });
});
