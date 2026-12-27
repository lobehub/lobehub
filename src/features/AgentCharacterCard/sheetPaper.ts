import { type CSSProperties, useEffect, useState } from 'react';

/** Dissolves the picture's border into the paper, for the rest of the colour difference. */
const EDGE_FADE =
  'linear-gradient(to right, transparent, #000 1.2%, #000 98.8%, transparent), linear-gradient(to bottom, transparent, #000 1.2%, #000 98.8%, transparent)';

export const SHEET_IMAGE_STYLE: CSSProperties = {
  height: '100%',
  maskComposite: 'intersect',
  maskImage: EDGE_FADE,
  objectFit: 'contain',
  width: '100%',
};

/** Under a sheet that shows no paper of its own, and until its colour has been read. */
export const DEFAULT_PAPER_COLOR = '#f1f3f5';

type Rgba = ArrayLike<number>;

/** Corners of one flat background differ by a few levels of compression noise, not more. */
const MAX_SPREAD = 14;
/** The ink on the card is dark; anything below this is not paper it can be read on. */
const MIN_LEVEL = 200;

/** The colour a sheet is drawn on, or `undefined` when its corners are not one light flat colour. */
export const toPaperColor = (corners: Rgba[]): string | undefined => {
  if (corners.some((corner) => corner[3] < 255)) return;

  const channels = [0, 1, 2].map((channel) => corners.map((corner) => corner[channel]));
  if (channels.some((values) => Math.max(...values) - Math.min(...values) > MAX_SPREAD)) return;
  if (channels.some((values) => Math.min(...values) < MIN_LEVEL)) return;

  return `rgb(${channels
    .map((values) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length))
    .join(' ')})`;
};

const readPaperColor = async (url: string, signal: AbortSignal) => {
  // Revalidated: storage may have cached the `<img>` answer without the CORS headers a read needs.
  const response = await fetch(url, { cache: 'no-cache', signal });
  if (!response.ok) return;

  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  const { height, width } = bitmap;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context?.drawImage(bitmap, 0, 0);
  bitmap.close();
  if (!context) return;

  const inset = 4;
  const corners = [
    [inset, inset],
    [width - inset - 1, inset],
    [inset, height - inset - 1],
    [width - inset - 1, height - inset - 1],
  ];

  return toPaperColor(corners.map(([x, y]) => context.getImageData(x, y, 1, 1).data));
};

/**
 * Each sheet is drawn on a pale tint of its character's own colour. The card takes that colour, so
 * the drawing has no visible edge.
 */
export const useSheetPaperColor = (url?: string): string | undefined => {
  const [paper, setPaper] = useState<{ color?: string; url: string }>();

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    readPaperColor(url, controller.signal).then(
      (color) => {
        if (!controller.signal.aborted) setPaper({ color, url });
      },
      // A sheet that cannot be read keeps the default paper; its faded border still blends in.
      () => {},
    );

    return () => controller.abort();
  }, [url]);

  return paper && paper.url === url ? paper.color : undefined;
};
