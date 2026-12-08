import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useArtboardStore } from '@/features/Artboard/store';

import { Artboard } from './index';

const mocks = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock('@/features/Artboard/Board', () => ({ default: () => null }));
vi.mock('@/features/Artboard/data/useArtboard', () => ({
  useArtboard: () => ({ data: mocks.data }),
}));
vi.mock('../components/Header', () => ({
  default: ({ onClose }: { onClose?: () => void }) => (
    <button data-testid="portal-close" onClick={onClose} />
  ),
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({
      popPortalView: vi.fn(),
      portalStack: [{ artboardId: 'art_1', type: 'artboard' }],
    }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: { artboardId: () => 'art_1' },
}));

afterEach(() => {
  useArtboardStore.setState({ gallery: false });
  mocks.data = undefined;
});

describe('Artboard portal view', () => {
  it('routes the board to its own conversation while shown, like the artboard page', () => {
    const { unmount } = render(<Artboard.Body />);
    expect(useArtboardStore.getState().gallery).toBe(true);

    unmount();
    expect(useArtboardStore.getState().gallery).toBe(false);
  });

  it('keeps the panel closable until the board has loaded', () => {
    const Header = Artboard.Header!;
    const { rerender } = render(<Header onClose={vi.fn()} />);
    expect(screen.getByTestId('portal-close')).toBeTruthy();

    mocks.data = { artboard: { id: 'art_1' } };
    rerender(<Header onClose={vi.fn()} />);
    expect(screen.queryByTestId('portal-close')).toBeNull();
  });
});
