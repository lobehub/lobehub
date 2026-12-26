import { render, screen } from '@testing-library/react';
import { SearchIcon } from 'lucide-react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import HeaderActions from './HeaderActions';

const mocks = vi.hoisted(() => ({
  enabled: true,
  hidden: false,
  toggleCommandMenu: vi.fn(),
  unreadCount: 7,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./useInboxUnreadCount', () => ({
  useInboxUnreadCount: () => ({ enabled: mocks.enabled, unreadCount: mocks.unreadCount }),
}));

vi.mock('./InboxModal', () => ({ openInboxModal: vi.fn() }));

vi.mock('@/hooks/useNavLayout', () => ({
  useNavLayout: () => ({
    topNavItems: [
      {
        hidden: mocks.hidden,
        icon: SearchIcon,
        key: 'search',
        onClick: mocks.toggleCommandMenu,
        title: 'Search',
      },
      { icon: null, key: 'home', title: 'Home', url: '/' },
    ],
  }),
}));

describe('HeaderActions', () => {
  beforeEach(() => {
    mocks.enabled = true;
    mocks.hidden = false;
    mocks.unreadCount = 7;
  });

  it('puts Search to the right of the inbox', () => {
    render(<HeaderActions />);

    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'inbox.title (7)',
      'Search',
    ]);
  });

  it('marks unread notifications with a dot instead of a count', () => {
    const { container } = render(<HeaderActions />);

    expect(screen.getByTestId('inbox-unread-dot')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('7');
  });

  it('shows no dot without unread notifications', () => {
    mocks.unreadCount = 0;
    render(<HeaderActions />);

    expect(screen.queryByTestId('inbox-unread-dot')).not.toBeInTheDocument();
  });

  it('keeps Search when the inbox is unavailable', () => {
    mocks.enabled = false;
    render(<HeaderActions />);

    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Search',
    ]);
  });
});
