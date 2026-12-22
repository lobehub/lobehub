/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TopicConversation from './index';

const mocks = vi.hoisted(() => ({
  location: { hash: '', pathname: '/topic/tpc_1', search: '' },
  owner: { agentId: 'agent-a', kind: 'agent' } as { agentId: string; kind: 'agent' } | undefined,
  paneAgentId: 'agent-a' as string | undefined,
  params: { topicId: 'tpc_1' } as { topicId?: string },
  useTopicOwner: vi.fn(),
}));

vi.mock('react-router', () => ({
  Navigate: ({ to }: { to: unknown }) => <div data-testid="navigate">{JSON.stringify(to)}</div>,
  useLocation: () => mocks.location,
  useParams: () => mocks.params,
}));
vi.mock('./useTopicOwner', () => ({
  useTopicOwner: (...args: unknown[]) => {
    mocks.useTopicOwner(...args);
    return { error: undefined, missing: false, owner: mocks.owner, revalidate: vi.fn() };
  },
}));
vi.mock('@/features/Conversation/useAgentConversationCoordinate', () => ({
  useAgentConversationCoordinate: () => [mocks.paneAgentId, 'tpc_1', null],
}));
vi.mock('@/hooks/useInitAgentConfig', () => ({
  useInitAgentConfig: () => ({ error: undefined, isLoading: false, mutate: vi.fn() }),
}));
vi.mock('@/routes/(main)/agent/_layout/useAgentIdStoreSync', () => ({
  useAgentIdStoreSync: vi.fn(),
}));
vi.mock('@/features/Artboard', () => ({ useRegisterArtboardTool: vi.fn() }));
vi.mock('@/features/Conversation/Workspace', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/routes/(main)/agent/features/Conversation', () => ({
  default: () => <div data-testid="conversation" />,
}));
vi.mock('@/routes/(main)/agent/features/Conversation/ChatHydration', () => ({
  default: () => null,
}));
vi.mock('@/routes/(main)/agent/features/Conversation/Header', () => ({ default: () => null }));
vi.mock('@/components/Skeleton/Conversation/Segment', () => ({
  default: () => <div data-testid="skeleton" />,
}));

describe('TopicConversation', () => {
  beforeEach(() => {
    mocks.location = { hash: '', pathname: '/topic/tpc_1', search: '' };
    mocks.owner = { agentId: 'agent-a', kind: 'agent' };
    mocks.paneAgentId = 'agent-a';
    mocks.params = { topicId: 'tpc_1' };
    mocks.useTopicOwner.mockReset();
  });

  it("renders once the pane's own coordinate carries the topic's agent", () => {
    render(<TopicConversation />);

    expect(screen.getByTestId('conversation')).toBeInTheDocument();
  });

  /** @example Electron split view: the other pane's agent owns the global store. */
  it('ignores a global agent that belongs to another pane', async () => {
    const { useChatStore } = await import('@/store/chat');
    useChatStore.setState({ activeAgentId: 'agent-other' }, false);

    render(<TopicConversation />);

    expect(screen.getByTestId('conversation')).toBeInTheDocument();
  });

  it('waits while the pane has not resolved the agent yet', () => {
    mocks.paneAgentId = undefined;

    render(<TopicConversation />);

    expect(screen.getByTestId('skeleton')).toBeInTheDocument();
  });

  /** @example A Home send opens `/topic?agent=` before the server has created the topic. */
  it("renders a Home send's draft for the agent its query names", () => {
    mocks.location = { hash: '', pathname: '/topic', search: '?agent=agent-a' };
    mocks.params = {};

    render(<TopicConversation />);

    expect(mocks.useTopicOwner).toHaveBeenCalledWith(undefined, 'agent-a');
    expect(screen.getByTestId('conversation')).toBeInTheDocument();
  });

  it('leaves a bare /topic with no agent', () => {
    mocks.location = { hash: '', pathname: '/topic', search: '' };
    mocks.owner = undefined;
    mocks.params = {};

    render(<TopicConversation />);

    expect(screen.getByTestId('navigate')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation')).not.toBeInTheDocument();
  });
});
