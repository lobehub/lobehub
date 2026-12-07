import type { ArtboardItem } from '@lobechat/types';
import { useThemeMode } from '@lobehub/ui';
import { createContext, type ReactNode, use, useMemo } from 'react';

import { type BoardModel, buildBoardModel } from './model';
import { useArtboardStore } from './store';

const BoardContext = createContext<BoardModel | null>(null);

interface BoardProviderProps {
  artboard: ArtboardItem;
  children: ReactNode;
  fileBaseUrl: string | null;
}

export const BoardProvider = ({ artboard, children, fileBaseUrl }: BoardProviderProps) => {
  const pageId = useArtboardStore((s) => s.pageId);
  const { isDarkMode } = useThemeMode();
  const appearance = isDarkMode ? 'dark' : 'light';
  const model = useMemo(
    () => buildBoardModel(artboard, fileBaseUrl, pageId, appearance),
    [appearance, artboard, fileBaseUrl, pageId],
  );
  return <BoardContext value={model}>{children}</BoardContext>;
};

/** A board outside the open-artboard store (e.g. a list preview), always on its first page. */
export const StaticBoardProvider = ({ artboard, children, fileBaseUrl }: BoardProviderProps) => {
  const model = useMemo(() => buildBoardModel(artboard, fileBaseUrl), [artboard, fileBaseUrl]);
  return <BoardContext value={model}>{children}</BoardContext>;
};

export const useBoard = () => {
  const model = use(BoardContext);
  if (!model) throw new Error('useBoard must be used inside BoardProvider');
  return model;
};
