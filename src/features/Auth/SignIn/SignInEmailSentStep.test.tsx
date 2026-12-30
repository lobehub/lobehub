import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SignInEmailSentStep } from './SignInEmailSentStep';

// Render the real English copy with its interpolation, so the test shows what the page says.
vi.mock('react-i18next', async (importOriginal) => {
  const { default: auth } = await import('@/locales/default/auth');
  return {
    ...(await importOriginal<object>()),
    useTranslation: () => ({
      i18n: { changeLanguage: vi.fn(), language: 'en-US' },
      t: (key: string, options?: Record<string, string>) =>
        ((auth as Record<string, string>)[key] ?? key).replaceAll(
          /{{(\w+)}}/g,
          (_, name: string) => options?.[name] ?? '',
        ),
    }),
  };
});

vi.mock('@/features/AuthCard', () => ({
  default: ({ subtitle, title }: { subtitle?: string; title?: string }) => (
    <div>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </div>
  ),
}));

const renderStep = (email: string, type: 'magicLink' | 'resetPassword') =>
  render(
    <SignInEmailSentStep
      email={email}
      sending={false}
      type={type}
      onBack={vi.fn()}
      onResend={vi.fn(async () => {})}
    />,
  );

describe('SignInEmailSentStep', () => {
  it('names the email address the link went to', () => {
    renderStep('user@example.com', 'magicLink');

    expect(
      screen.getByText('We sent a sign-in link to user@example.com. Open it to finish signing in.'),
    ).toBeInTheDocument();
  });

  it("refers to the account's email instead of calling the username an address", () => {
    renderStep('myusername', 'magicLink');

    expect(
      screen.getByText(
        'We sent a sign-in link to the email address of myusername. Open it to finish signing in.',
      ),
    ).toBeInTheDocument();
  });

  it('does the same for a password reset requested by username', () => {
    renderStep('myusername', 'resetPassword');

    expect(
      screen.getByText(
        'We sent a password reset link to the email address of myusername. Open it to set a new password.',
      ),
    ).toBeInTheDocument();
  });
});
