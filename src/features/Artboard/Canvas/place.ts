import type { ViewState } from './useViewport';

export const MIN_K = 0.08;
export const MAX_K = 2;

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A view by what sits in its middle, so it means the same in a canvas of any size. */
export interface CenteredView {
  cx: number;
  cy: number;
  k: number;
}

export interface CanvasSize {
  height: number;
  width: number;
}

/**
 * Where the canvas was left, in the form that is written down. `view` is missing when
 * the whole page is shown: that follows the window and the page's content.
 */
export interface SavedPlace {
  page: string;
  view?: string;
}

export const toCentered = (view: ViewState, { height, width }: CanvasSize): CenteredView => ({
  cx: (width / 2 - view.x) / view.k,
  cy: (height / 2 - view.y) / view.k,
  k: view.k,
});

export const fromCentered = (
  { cx, cy, k }: CenteredView,
  { height, width }: CanvasSize,
): ViewState => ({ k, x: width / 2 - cx * k, y: height / 2 - cy * k });

export const formatView = ({ cx, cy, k }: CenteredView) =>
  [Number(cx.toFixed(1)), Number(cy.toFixed(1)), Number(k.toPrecision(5))].join('_');

/** Reads a view back, or nothing when the text was edited into something unusable. */
export const parseView = (text: string | undefined): CenteredView | undefined => {
  const parts = text?.split('_') ?? [];
  if (parts.length !== 3 || parts.some((part) => !part)) return;
  const [cx, cy, k] = parts.map(Number);
  if (![cx, cy, k].every(Number.isFinite) || k <= 0) return;
  return { cx, cy, k: clamp(k, MIN_K, MAX_K) };
};

export const isSamePlace = (a: SavedPlace | null, b: SavedPlace | null) =>
  a?.page === b?.page && a?.view === b?.view;
