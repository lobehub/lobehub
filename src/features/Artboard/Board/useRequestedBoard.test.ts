import type { ArtboardItem } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BoardProvider } from '../BoardContext';
import { artboardActions, useArtboardStore } from '../store';
import { useRequestedBoard } from './useRequestedBoard';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@lobehub/ui', () => ({ toast: { info } }));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

const artboard = (boardIds: string[]) =>
  ({
    content: {
      boards: boardIds.map((id) => ({
        groupId: null,
        id,
        pageId: 'p2',
        rect: { h: 400, w: 640, x: 0, y: 0 },
        roundId: null,
      })),
      edges: [],
      groups: [],
      pages: [
        { id: 'p1', name: 'One', sortOrder: 0 },
        { id: 'p2', name: 'Two', sortOrder: 1 },
      ],
      questions: [],
      rounds: [],
    },
    id: 'art_1',
    phase: 'discuss',
  }) as unknown as ArtboardItem;

const open = (refreshing: boolean, boardIds = ['b1']) => {
  let current = artboard(boardIds);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(BoardProvider, { artboard: current, children, fileBaseUrl: null });
  const view = renderHook((props: { refreshing: boolean }) => useRequestedBoard(props.refreshing), {
    initialProps: { refreshing },
    wrapper,
  });
  return (next: { boardIds: string[]; refreshing: boolean }) => {
    current = artboard(next.boardIds);
    view.rerender({ refreshing: next.refreshing });
  };
};

afterEach(() => {
  act(() => artboardActions.reset());
  info.mockReset();
});

describe('useRequestedBoard', () => {
  it('goes to the requested board on its page once the artboard is bound', () => {
    artboardActions.requestBoard('art_1', 'b1');
    open(false);
    expect(useArtboardStore.getState().selected).toBeNull();

    // The artboard is bound by a parent, whose effect runs after this one.
    act(() => artboardActions.bindBoard('art_1'));

    expect(useArtboardStore.getState()).toMatchObject({
      camera: { id: 'b1', kind: 'item' },
      pageId: 'p2',
      requested: null,
      selected: 'b1',
    });
  });

  it('waits for the up-to-date artboard before it calls a board gone', () => {
    artboardActions.bindBoard('art_1');
    artboardActions.requestBoard('art_1', 'b2');
    const update = open(true);
    expect(info).not.toHaveBeenCalled();

    update({ boardIds: ['b1', 'b2'], refreshing: false });

    expect(useArtboardStore.getState().selected).toBe('b2');
    expect(info).not.toHaveBeenCalled();
  });

  it('says so when the board was removed, and only once', () => {
    artboardActions.bindBoard('art_1');
    artboardActions.requestBoard('art_1', 'gone');
    const update = open(false);
    update({ boardIds: ['b1'], refreshing: true });
    update({ boardIds: ['b1'], refreshing: false });

    expect(info).toHaveBeenCalledTimes(1);
    expect(useArtboardStore.getState()).toMatchObject({ requested: null, selected: null });
  });

  it('leaves a request for another artboard alone', () => {
    artboardActions.bindBoard('art_1');
    artboardActions.requestBoard('art_2', 'b1');
    open(false);

    expect(useArtboardStore.getState()).toMatchObject({
      requested: { artboardId: 'art_2', boardId: 'b1' },
      selected: null,
    });
  });
});
