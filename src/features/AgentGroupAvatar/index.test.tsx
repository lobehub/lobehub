/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import AgentGroupAvatar from './index';

vi.mock('@/features/GroupAvatar', () => ({
  default: ({ size }: { size?: number }) => (
    <div data-size={size} data-testid="group-avatar-fallback" />
  ),
}));

describe('AgentGroupAvatar', () => {
  it('falls back to GroupAvatar when the custom group avatar image fails to load', () => {
    render(
      <AgentGroupAvatar
        avatar="https://example.com/missing.png"
        memberAvatars={[{ avatar: '🤖' }]}
        size={32}
      />,
    );

    const img = screen.getByRole('img');
    fireEvent.error(img);

    expect(screen.getByTestId('group-avatar-fallback')).toBeInTheDocument();
  });
});
