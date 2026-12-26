/**
 * @vitest-environment happy-dom
 */
import type { ChannelRunTopicSource } from '@lobechat/types';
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
    href,
    icon,
    title,
  }: {
    description?: ReactNode;
    href?: string;
    icon?: ReactNode;
    title?: ReactNode;
  }) => (
    <div>
      <div data-testid="icon">{icon}</div>
      <a data-testid="title" href={href}>
        {title}
      </a>
      <div data-testid="description">{description}</div>
    </div>
  ),
}));

const run: ChannelRunTopicSource = {
  channel: { id: 'chn_1', projectId: null, title: 'Dataset' },
  preview: 'Set up the studio',
  requester: { avatar: null, id: 'u1', name: 'Arvin', type: 'user' },
  thread: null,
};

describe('ChannelRunTopicItem', () => {
  it('marks a run among the Agent topics with a # badge', () => {
    render(
      <ChannelRunTopicItem
        agentId="agt_1"
        run={run}
        topic={{ id: 'tpc_1', title: 'Build the dataset studio' }}
      />,
    );

    const badge = screen.getByTestId('channel-run-badge');
    expect(badge.getAttribute('aria-label')).toBe('# Dataset');
    expect(badge.querySelector('[data-testid="requester-avatar"]')).not.toBeNull();
    expect(screen.getByTestId('title').textContent).toBe('Build the dataset studio');
  });

  it("opens the topic, not the Channel, for a guest's run as for any other", () => {
    for (const forGuest of [undefined, true]) {
      const { unmount } = render(
        <ChannelRunTopicItem
          agentId="agt_1"
          run={{ ...run, forGuest }}
          topic={{ id: 'tpc_1', title: 'Analyse' }}
        />,
      );
      expect(screen.getByTestId('title').getAttribute('href')).toBe('/agent/agt_1/tpc_1');
      unmount();
    }
  });

  it('names a run without a title by its request', () => {
    render(<ChannelRunTopicItem agentId="agt_1" run={run} topic={{ id: 'tpc_1', title: '' }} />);

    expect(screen.getByTestId('title').textContent).toBe('Set up the studio');
  });
});

describe('channelRunTopicPlace', () => {
  it('names the Channel and Thread for the badge tooltip', () => {
    expect(channelRunTopicPlace({ ...run, thread: { id: 'cht_1', title: 'T' } })).toBe(
      '# Dataset › T',
    );
  });
});
