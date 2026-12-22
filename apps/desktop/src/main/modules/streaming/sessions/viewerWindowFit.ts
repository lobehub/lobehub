export interface WindowRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

const MAX_SCREEN_FRACTION = 0.8;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Bounds that show a whole source of `source` pixels below the viewer's toolbar
 * (`chromeHeight`): as large as fits in 80% of the screen's work area, centered where the window
 * was, and kept on that screen.
 */
export const fitViewerBounds = ({
  chromeHeight,
  current,
  minWidth,
  source,
  workArea,
}: {
  chromeHeight: number;
  current: WindowRect;
  minWidth: number;
  source: { height: number; width: number };
  workArea: WindowRect;
}): WindowRect => {
  const aspect = source.width / source.height;
  const maxWidth = workArea.width * MAX_SCREEN_FRACTION;
  let pictureHeight = workArea.height * MAX_SCREEN_FRACTION - chromeHeight;
  let width = pictureHeight * aspect;
  if (width > maxWidth) {
    width = maxWidth;
    pictureHeight = width / aspect;
  }
  const fittedWidth = Math.max(minWidth, Math.round(width));
  const height = Math.round(pictureHeight + chromeHeight);
  const centerX = current.x + current.width / 2;
  const centerY = current.y + current.height / 2;
  return {
    height,
    width: fittedWidth,
    x: clamp(
      Math.round(centerX - fittedWidth / 2),
      workArea.x,
      workArea.x + workArea.width - fittedWidth,
    ),
    y: clamp(Math.round(centerY - height / 2), workArea.y, workArea.y + workArea.height - height),
  };
};
