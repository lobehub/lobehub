/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TopicConversation from './index';

const mocks = vi.hoisted(() => ({
  paneAgentId: 'agent-a' as string | undefined,
  owner: { agentId: 'agent-a', kind: 'agent' } as const,
}));

vi.mock('react-router', () => ({
  Navigate: () => null,
  useLocation: () => ({ hash: '', search: '' }),
  useParams: () => ({ topicId: 'tpc_1' }),
}));
vi.mock('./useTopicOwner', () => ({
  useTopicOwner: () => ({
    error: undefined,
    missing: false,
    owner: mocks.owner,
    revalidate: vi.fn(),
  }),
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
    mocks.paneAgentId = 'agent-a';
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
});
