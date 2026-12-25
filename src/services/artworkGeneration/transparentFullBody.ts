import { cutOutFlatBackground } from './cutOutFlatBackground';

interface CutOutArtworkOptions {
  /** Crop the file to the surviving subject instead of keeping the source canvas. */
  crop: boolean;
  /** Also clear backdrop the character encloses — see `CutOutOptions.enclosed`. */
  enclosed?: boolean;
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
  { crop, enclosed, fileName }: CutOutArtworkOptions,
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
    const { applied, bounds } = cutOutFlatBackground(imageData, { enclosed });
    if (!applied || !bounds) return;

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.putImageData(imageData, 0, 0);

    if (!crop) return toPngFile(canvas, fileName);

    const cropped = document.createElement('canvas');
    cropped.width = bounds.width;
    cropped.height = bounds.height;
    const croppedContext = cropped.getContext('2d');
    if (!croppedContext) return;

    croppedContext.drawImage(
      canvas,
      bounds.left,
      bounds.top,
      bounds.width,
      bounds.height,
      0,
      0,
      bounds.width,
      bounds.height,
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
export const cutOutFullBodyArtwork = (url: string, options?: { enclosed?: boolean }) =>
  cutOutCharacterArtwork(url, {
    crop: true,
    enclosed: options?.enclosed,
    fileName: 'full-body.png',
  });

/**
 * Avatars keep their square canvas: every avatar slot is square, and the prompt
 * already asks for a head-dominant close-up, so cropping would only turn a
 * consistent square into an arbitrary rectangle.
 */
export const cutOutAvatarArtwork = (url: string) =>
  cutOutCharacterArtwork(url, { crop: false, fileName: 'avatar.png' });
