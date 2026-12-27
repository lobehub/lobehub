import type { ArtboardBoardView } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { artboardActions, useArtboardStore } from '../store';
import { useBoardContextMenu } from './useBoardContextMenu';

const { copyToClipboard, showContextMenu } = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  showContextMenu: vi.fn(),
}));

vi.mock('@lobehub/ui', () => ({
  copyToClipboard,
  Icon: () => null,
  showContextMenu,
  toast: { success: vi.fn() },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAppOrigin', () => ({ useAppOrigin: () => 'https://app.lobehub.com' }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => 'ws_1',
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => 'acme',
}));
vi.mock('../BoardContext', () => ({
  useBoard: () => ({
    artboard: { content: { groups: [], pages: [] }, id: 'art_1', title: 'Look' },
  }),
}));

const board = {
  id: 'b1',
  source: { hash: 'h', kind: 'file', path: 'a.html' },
  title: 'Sheet',
  type: 'html',
} as ArtboardBoardView;

const openMenu = () => {
  const { result } = renderHook(() => useBoardContextMenu());
  const preventDefault = vi.fn();
  act(() => result.current({ preventDefault } as unknown as MouseEvent, board));
  expect(preventDefault).toHaveBeenCalled();
  return showContextMenu.mock.lastCall![0] as { key: string; onClick: () => void }[];
};

afterEach(() => {
  act(() => artboardActions.reset());
  vi.clearAllMocks();
});

describe('useBoardContextMenu', () => {
  it.each([
    ['copyId', 'b1'],
    ['copyLink', 'https://app.lobehub.com/acme/artboards/art_1?board=b1'],
    ['copyPrompt', expect.stringContaining('LOBEHUB_WORKSPACE_ID=ws_1 lh artboard read art_1')],
  ])('%s copies what an agent needs to find the board', (key, expected) => {
    openMenu()
      .find((item) => item.key === key)!
      .onClick();

    expect(copyToClipboard).toHaveBeenCalledWith(expected);
  });

  it('selects the board while discussing, and keeps the comment tool and acceptance as they are', () => {
    openMenu();
    expect(useArtboardStore.getState().selected).toBe('b1');

    act(() => artboardActions.setTool('comment'));
    openMenu();
    expect(useArtboardStore.getState().selected).toBeNull();

    act(() => artboardActions.setMode('verify'));
    openMenu();
    expect(useArtboardStore.getState().selected).toBeNull();
  });
});
