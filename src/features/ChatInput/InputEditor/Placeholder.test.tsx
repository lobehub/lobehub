import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Placeholder from './Placeholder';

const state = vi.hoisted(() => ({
  chatInput: { expand: false, resolveAlternateSend: undefined as (() => boolean) | undefined },
  followUpBehavior: 'steer' as 'queue' | 'steer',
  useCmdEnterToSend: false,
}));

vi.mock('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/user', () => ({
  useUserStore: <T,>(selector: (s: unknown) => T) => selector({}),
}));
vi.mock('@/store/user/selectors', () => ({
  preferenceSelectors: { useCmdEnterToSend: () => state.useCmdEnterToSend },
  userGeneralSettingsSelectors: { followUpBehavior: () => state.followUpBehavior },
}));
vi.mock('../store', () => ({
  useChatInputStore: <T,>(selector: (s: typeof state.chatInput) => T) => selector(state.chatInput),
}));
vi.mock('@/features/ChatInput/hooks/useAgentId', () => ({ useAgentId: () => 'agent-1' }));
vi.mock('../hooks/useEffectiveAgentMode', () => ({
  useEffectiveAgentMode: () => ({ isAgentRuntimeMode: true }),
}));

describe('Placeholder — follow-up hint for Cmd/Ctrl+Enter', () => {
  beforeEach(() => {
    state.chatInput = { expand: false, resolveAlternateSend: () => true };
    state.followUpBehavior = 'steer';
    state.useCmdEnterToSend = false;
  });

  it('names the opposite behavior where the host offers the alternate send', () => {
    render(<Placeholder variant="followUp" />);
    expect(screen.getByText('followUpPlaceholderAlternate.queue')).toBeTruthy();

    state.followUpBehavior = 'queue';
    render(<Placeholder variant="followUp" />);
    expect(screen.getByText('followUpPlaceholderAlternate.steer')).toBeTruthy();
  });

  // Expanded, Cmd/Ctrl+Enter is the plain send key, so the hint would promise
  // a behavior the key does not have.
  it('drops the hint in the expanded composer', () => {
    state.chatInput.expand = true;
    render(<Placeholder variant="followUp" />);

    expect(screen.queryByText(/followUpPlaceholderAlternate/)).toBeNull();
    expect(screen.getByText('followUpPlaceholder')).toBeTruthy();
  });

  it('drops the hint where Cmd/Ctrl+Enter is the send key, or the host has no alternate send', () => {
    state.useCmdEnterToSend = true;
    const { unmount } = render(<Placeholder variant="followUp" />);
    expect(screen.getByText('followUpPlaceholder')).toBeTruthy();
    unmount();

    state.useCmdEnterToSend = false;
    state.chatInput.resolveAlternateSend = undefined;
    render(<Placeholder variant="followUp" />);
    expect(screen.getByText('followUpPlaceholder')).toBeTruthy();
  });
});
