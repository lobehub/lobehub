export interface WindowRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

const MAX_SCREEN_FRACTION = 0.95;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Electron bounds are in device-independent pixels. Match the source's physical pixels
 * unless the picture and toolbar together would exceed 95% of the display's work area.
 */
export const fitViewerBounds = ({
  chromeHeight,
  current,
  minWidth,
  scaleFactor,
  source,
  workArea,
}: {
  chromeHeight: number;
  current: WindowRect;
  minWidth: number;
  scaleFactor: number;
  source: { height: number; width: number };
  workArea: WindowRect;
}): WindowRect => {
  const maxWidth = Math.floor(workArea.width * MAX_SCREEN_FRACTION);
  const maxPictureHeight = Math.max(
    1,
    Math.floor(workArea.height * MAX_SCREEN_FRACTION) - chromeHeight,
  );
  const scale = Math.min(
    1 / scaleFactor,
    maxWidth / source.width,
    maxPictureHeight / source.height,
  );
  const fittedWidth = Math.max(minWidth, Math.round(source.width * scale));
  const height = Math.round(source.height * scale) + chromeHeight;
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
