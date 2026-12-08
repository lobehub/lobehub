import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useArtboardStore } from '@/features/Artboard/store';

import { Artboard } from './index';

vi.mock('@/features/Artboard/Board', () => ({ default: () => null }));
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

afterEach(() => useArtboardStore.setState({ gallery: false }));

describe('Artboard portal view', () => {
  it('routes the board to its own conversation while shown, like the artboard page', () => {
    const { unmount } = render(<Artboard.Body />);
    expect(useArtboardStore.getState().gallery).toBe(true);

    unmount();
    expect(useArtboardStore.getState().gallery).toBe(false);
  });
});
