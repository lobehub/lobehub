import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RecentListItem from './Item';

const mocks = vi.hoisted(() => ({ workspaceId: 'ws-1' as string | null }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.workspaceId,
}));
vi.mock('@/features/AgentTasks/shared/useUserDisplayMeta', () => ({
  useUserDisplayMeta: (userId?: string | null) =>
    userId === 'user_arvin' ? { avatar: 'https://a.png', title: 'Arvin Xu' } : undefined,
}));
vi.mock('@/components/UserAvatar', () => ({
  default: ({ name }: { name: string }) => <span data-testid="recent-avatar">{name}</span>,
}));
vi.mock('./useDropdownMenu', () => ({
  useRecentDocumentMenu: () => () => [{ key: 'document', label: 'Document menu' }],
  useRecentTopicMenu: () => () => [{ key: 'topic', label: 'Topic menu' }],
}));
vi.mock('@/hooks/usePrefetchAgent', () => ({ usePrefetchAgent: () => vi.fn() }));
vi.mock('@/hooks/usePrefetchPage', () => ({ usePrefetchPage: () => vi.fn() }));

const topic = {
  agentId: 'agt_1',
  icon: '',
  id: 'tpc_1',
  routePath: '/topic/tpc_1',
  status: null,
  title: 'Weekly report',
  type: 'topic' as const,
  updatedAt: new Date(),
  userId: 'user_arvin',
};

describe('RecentListItem', () => {
  beforeEach(() => {
    mocks.workspaceId = 'ws-1';
  });

  it("leads a workspace conversation with its sender's avatar", () => {
    render(<RecentListItem {...topic} />);

    expect(screen.getByTestId('recent-avatar')).toHaveTextContent('Arvin Xu');
  });

  it('stays title-only when the sender is unknown', () => {
    render(<RecentListItem {...topic} userId="user_gone" />);

    expect(screen.queryByTestId('recent-avatar')).not.toBeInTheDocument();
  });

  it('stays title-only outside a workspace', () => {
    mocks.workspaceId = null;
    render(<RecentListItem {...topic} />);

    expect(screen.queryByTestId('recent-avatar')).not.toBeInTheDocument();
    expect(screen.getByText('Weekly report')).toBeInTheDocument();
  });

  it.each([
    ['topic', 'Topic menu'],
    ['document', 'Document menu'],
  ] as const)('opens the %s menu of the row', async (type, label) => {
    render(<RecentListItem {...topic} type={type} />);

    const button = screen.getByRole('button', { name: 'more' });
    fireEvent.pointerEnter(button);
    fireEvent.click(button);

    expect(await screen.findByText(label)).toBeInTheDocument();
  });
});
