import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useArtboardStore } from '@/features/Artboard/store';

import { Artboard } from './index';

const mocks = vi.hoisted(() => ({
  data: undefined as unknown,
  isLoading: false,
  pop: vi.fn(),
  suspended: false,
}));

const never = new Promise(() => {});
vi.mock('@/features/Artboard/Board', () => ({
  default: () => {
    if (mocks.suspended) throw never;
    return null;
  },
}));
vi.mock('@/features/Artboard/Board/Skeleton', () => ({
  default: ({ onClose }: { onClose?: () => void }) => (
    <button data-testid="skeleton-close" onClick={onClose} />
  ),
}));
vi.mock('@/features/Artboard/data/useArtboard', () => ({
  useArtboard: () => ({ data: mocks.data, isLoading: mocks.isLoading }),
}));
vi.mock('../components/Header', () => ({
  default: ({ onClose }: { onClose?: () => void }) => (
    <button data-testid="portal-close" onClick={onClose} />
  ),
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({
      popPortalView: mocks.pop,
      portalStack: [{ artboardId: 'art_1', type: 'artboard' }],
    }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: { artboardId: () => 'art_1' },
}));

afterEach(() => {
  useArtboardStore.setState({ gallery: false });
  mocks.data = undefined;
  mocks.isLoading = false;
  mocks.suspended = false;
});

describe('Artboard portal view', () => {
  it('routes the board to its own conversation while shown, like the artboard page', () => {
    const { unmount } = render(<Artboard.Body />);
    expect(useArtboardStore.getState().gallery).toBe(true);

    unmount();
    expect(useArtboardStore.getState().gallery).toBe(false);
  });

  it('shows its own header only when the board draws none', () => {
    const Header = Artboard.Header!;
    mocks.isLoading = true;
    const { rerender } = render(<Header onClose={vi.fn()} />);
    expect(screen.queryByTestId('portal-close')).toBeNull();

    // The read failed: the board shows an error without a header.
    mocks.isLoading = false;
    rerender(<Header onClose={vi.fn()} />);
    expect(screen.getByTestId('portal-close')).toBeTruthy();

    mocks.data = { artboard: { id: 'art_1' } };
    rerender(<Header onClose={vi.fn()} />);
    expect(screen.queryByTestId('portal-close')).toBeNull();
  });

  it('can be closed while the code of the board loads', async () => {
    mocks.suspended = true;
    render(<Artboard.Body />);
    fireEvent.click(await screen.findByTestId('skeleton-close'));
    expect(mocks.pop).toHaveBeenCalled();
  });
});
