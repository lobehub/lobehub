/**
 * @vitest-environment happy-dom
 */
import type { ChannelRunTopic } from '@lobechat/types';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import ChannelRunTopicItem, { channelRunTopicPlace } from './ChannelRunTopicItem';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => undefined,
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: { activeTopicId?: string }) => unknown) => selector({}),
}));
vi.mock('./RequesterAvatar', () => ({
  default: () => <span data-testid="requester-avatar" />,
}));
vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({
    description,
    icon,
    title,
  }: {
    description?: ReactNode;
    icon?: ReactNode;
    title?: ReactNode;
  }) => (
    <div>
      <div data-testid="icon">{icon}</div>
      <div data-testid="title">{title}</div>
      <div data-testid="description">{description}</div>
    </div>
  ),
}));

const topic: ChannelRunTopic = {
  channel: { id: 'chn_1', projectId: null, title: 'Dataset' },
  createdAt: new Date(),
  id: 'tpc_1',
  preview: null,
  requester: { avatar: null, id: 'u1', name: 'Arvin', type: 'user' },
  thread: null,
  title: 'Build the dataset studio',
  totalCost: 0,
  totalTokens: 0,
  updatedAt: new Date(),
};

describe('ChannelRunTopicItem', () => {
  it('marks a run among the Agent topics with a # badge instead of a Channel line', () => {
    render(<ChannelRunTopicItem showChannel agentId="agt_1" topic={topic} />);

    const badge = screen.getByTestId('channel-run-badge');
    expect(badge.getAttribute('aria-label')).toBe('# Dataset');
    expect(badge.querySelector('[data-testid="requester-avatar"]')).not.toBeNull();
    expect(screen.getByTestId('description').textContent).toBe('');
  });

  it('keeps the Thread line and no badge under its Channel group', () => {
    render(
      <ChannelRunTopicItem
        agentId="agt_1"
        topic={{ ...topic, thread: { id: 'cht_1', title: 'Sidebar polish' } }}
      />,
    );

    expect(screen.queryByTestId('channel-run-badge')).toBeNull();
    expect(screen.getByTestId('description').textContent).toBe('› Sidebar polish');
  });
});

describe('channelRunTopicPlace', () => {
  it('names the Channel and Thread for the badge tooltip', () => {
    expect(channelRunTopicPlace({ ...topic, thread: { id: 'cht_1', title: 'T' } }, true)).toBe(
      '# Dataset › T',
    );
  });
});
