export interface ViewRect {
  height: number;
  left: number;
  top: number;
  width: number;
}

/**
 * Where `rect` (0..1 of the content) shows in a view that shows `content` scaled to fit
 * (object-fit: contain, centered), in the view's client coordinates.
 */
export const contentRectIn = (
  rect: { height: number; width: number; x: number; y: number },
  view: ViewRect,
  content: { height: number; width: number },
): ViewRect => {
  const scale = Math.min(view.width / content.width, view.height / content.height);
  const shownWidth = content.width * scale;
  const shownHeight = content.height * scale;
  return {
    height: rect.height * shownHeight,
    left: view.left + (view.width - shownWidth) / 2 + rect.x * shownWidth,
    top: view.top + (view.height - shownHeight) / 2 + rect.y * shownHeight,
    width: rect.width * shownWidth,
  };
};

/**
 * Maps a client point on a view that shows `content` scaled to fit (object-fit: contain, centered)
 * to 0..1 of the content. Points in the letterbox bars return undefined unless `clamp` is set, which
 * a drag that started on the picture uses so it can end at the edge.
 */
export const normalizeViewPoint = (
  client: { x: number; y: number },
  view: ViewRect,
  content: { height: number; width: number },
  options: { clamp?: boolean } = {},
): { x: number; y: number } | undefined => {
  const scale = Math.min(view.width / content.width, view.height / content.height);
  const shownWidth = content.width * scale;
  const shownHeight = content.height * scale;
  const x = (client.x - view.left - (view.width - shownWidth) / 2) / shownWidth;
  const y = (client.y - view.top - (view.height - shownHeight) / 2) / shownHeight;
  if (options.clamp) return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  if (x < 0 || x > 1 || y < 0 || y > 1) return undefined;
  return { x, y };
};
