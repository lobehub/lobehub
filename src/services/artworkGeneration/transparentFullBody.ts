import type { CutOutOptions, SubjectBounds } from './cutOutFlatBackground';
import { cutOutFlatBackground } from './cutOutFlatBackground';
import { seatBust } from './seatBust';

type FixedBackdropOptions = Pick<CutOutOptions, 'fixedBackdrop'>;

interface CutOutArtworkOptions extends FixedBackdropOptions {
  /** The part of the canvas to keep; the whole source canvas when omitted. */
  crop?: (bounds: SubjectBounds, canvas: { height: number; width: number }) => SubjectBounds;
  fileName: string;
}

const toPngFile = async (canvas: HTMLCanvasElement, fileName: string) => {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return;

  return new File([blob], fileName, { type: 'image/png' });
};

/**
 * Keys the flat backdrop out of a freshly generated character image and returns
 * it as a transparent PNG.
 *
 * Returns `undefined` whenever the source cannot be read or the cut-out looks
 * untrustworthy, so callers fall back to the original artwork instead of
 * showing a half-erased character.
 */
const cutOutCharacterArtwork = async (
  url: string,
  { crop, fixedBackdrop, fileName }: CutOutArtworkOptions,
): Promise<File | undefined> => {
  try {
    const response = await fetch(url);
    if (!response.ok) return;

    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;

    const context = canvas.getContext('2d');
    if (!context) return;

    context.drawImage(bitmap, 0, 0);
    bitmap.close();

    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const { applied, bounds } = cutOutFlatBackground(imageData, { fixedBackdrop });
    if (!applied || !bounds) return;

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.putImageData(imageData, 0, 0);

    if (!crop) return toPngFile(canvas, fileName);

    const box = crop(bounds, canvas);
    const cropped = document.createElement('canvas');
    cropped.width = box.width;
    cropped.height = box.height;
    const croppedContext = cropped.getContext('2d');
    if (!croppedContext) return;

    croppedContext.drawImage(
      canvas,
      box.left,
      box.top,
      box.width,
      box.height,
      0,
      0,
      box.width,
      box.height,
    );

    return toPngFile(cropped, fileName);
  } catch (error) {
    console.error('Failed to cut out the artwork background:', error);

    return;
  }
};

/**
 * Full-body artwork is cropped to the character so the file's edges are its
 * edges: the model frames a standing figure with whatever margin it likes, and
 * a surface cannot size artwork it has to guess the padding of.
 */
export const cutOutFullBodyArtwork = (url: string, options?: FixedBackdropOptions) =>
  cutOutCharacterArtwork(url, { ...options, crop: (bounds) => bounds, fileName: 'full-body.png' });

/**
 * Avatars stay square: every avatar slot is square, and cropping to the character
 * would only turn a consistent square into an arbitrary rectangle. A head-dominant
 * close-up keeps its canvas; the portraits drawn on a fixed backdrop are reframed,
 * see {@link seatBust}.
 */
export const cutOutAvatarArtwork = (url: string, options?: FixedBackdropOptions) =>
  cutOutCharacterArtwork(url, {
    ...options,
    crop: options?.fixedBackdrop ? seatBust : undefined,
    fileName: 'avatar.png',
  });
