import type { ArtboardBoardView } from '@lobechat/types';

const SCREEN_RADIUS = 8;
/** Keeps a board that is small on screen from turning into a pill. */
const MAX_SIDE_RATIO = 0.06;

/** A board's corner radius in canvas units: the same size on screen at any zoom, up to a cap. */
export const boardRadius = ({ h, w }: Pick<ArtboardBoardView['rect'], 'h' | 'w'>, k: number) =>
  Math.min(SCREEN_RADIUS / k, Math.min(w, h) * MAX_SIDE_RATIO);
