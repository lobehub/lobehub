import type { ArtboardBoardView, ArtboardRect } from '@lobechat/types';

import { BOARD_LABEL_FONT, BOARD_LABEL_ICON, textWidth } from './Canvas/boardLabelLayout';

/** Titles grow against the canvas as it zooms out; this is about their largest size on it. */
const TITLE_SCALE = 2.5;
export const TITLE_HEIGHT = 45;

/** The space a board's title takes above it. Decisions carry their title inside. */
export const boardTitleRect = ({
  rect,
  title,
  type,
}: Pick<ArtboardBoardView, 'rect' | 'title' | 'type'>): ArtboardRect | undefined => {
  if (type === 'decision' || !title) return;
  const row = textWidth(title, BOARD_LABEL_FONT) + (type === 'image' ? BOARD_LABEL_ICON : 0);
  return {
    h: TITLE_HEIGHT,
    w: Math.min(rect.w, row * TITLE_SCALE),
    x: rect.x,
    y: rect.y - TITLE_HEIGHT,
  };
};
