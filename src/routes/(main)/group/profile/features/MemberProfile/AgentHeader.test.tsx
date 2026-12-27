/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import AgentHeader from './AgentHeader';

vi.mock('@/components/EmojiPicker', () => ({
  default: ({ customRender }: { customRender?: () => ReactNode }) => (
    <div data-testid="emoji-picker">{customRender?.()}</div>
  ),
}));

vi.mock('@/routes/(main)/group/features/GroupAvatar', () => ({
  default: () => <div data-testid="supervisor-avatar" />,
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: true }),
}));

vi.mock('@/store/groupProfile', () => ({
  useGroupProfileStore: (selector: (s: { activeTabId: string }) => unknown) =>
    selector({ activeTabId: 'agent-member-1' }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) => selector({ updateAgentMetaById: vi.fn() }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentSelectors: {
    getAgentMetaById: () => () => ({
      avatar: '',
      backgroundColor: 'rgba(0,0,0,0)',
      title: 'Researcher',
    }),
  },
}));

vi.mock('@/store/file', () => ({
  useFileStore: (selector: (s: { uploadWithProgress: unknown }) => unknown) =>
    selector({ uploadWithProgress: vi.fn() }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: () => 'en-US',
}));

vi.mock('@/store/global/selectors', () => ({
  globalGeneralSelectors: { currentLanguage: () => 'en-US' },
}));

describe('MemberProfile AgentHeader', () => {
  it('renders the member AgentAvatar instead of SupervisorAvatar for default-avatar members', () => {
    const { container } = render(<AgentHeader />);

    expect(screen.queryByTestId('supervisor-avatar')).toBeNull();
    expect(container.querySelector('svg[aria-label="Researcher"]')).not.toBeNull();
  });

  it('keeps SupervisorAvatar in readOnly supervisor mode', () => {
    render(<AgentHeader readOnly />);

    expect(screen.getByTestId('supervisor-avatar')).toBeInTheDocument();
  });
});
