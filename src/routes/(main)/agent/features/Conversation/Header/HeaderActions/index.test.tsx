import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import HeaderActions from './index';

vi.mock('./useMenu', () => ({
  useMenu: () => ({
    menuHeader: <div data-testid={'topic-info-header'} />,
    menuItems: () => [{ key: 'share', label: 'Share' }],
  }),
}));

describe('Conversation header actions', () => {
  it('opens the topic menu under the topic info', async () => {
    render(<HeaderActions />);

    fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByTestId('topic-info-header')).toBeInTheDocument();
    expect(screen.getByText('Share')).toBeInTheDocument();
  });
});
