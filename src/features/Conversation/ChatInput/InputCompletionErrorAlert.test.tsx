import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { InputCompletionErrorAlertContent } from './InputCompletionErrorAlert';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/ChatInput/store', () => ({
  selectors: {},
  useChatInputStore: () => vi.fn(),
}));

describe('InputCompletionErrorAlertContent', () => {
  it.each([
    ['InvalidProviderAPIKey', 'credential'],
    ['Failed to fetch', 'temporary'],
  ])('says why suggestions paused after %s and links to their setting', (message, reason) => {
    render(<InputCompletionErrorAlertContent inputCompletionError={{ message }} />, {
      wrapper: MemoryRouter,
    });

    expect(screen.getByText(`input.inputCompletionError.reason.${reason}`)).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/settings/conversation#conversation-inputCompletion',
    );
  });
});
