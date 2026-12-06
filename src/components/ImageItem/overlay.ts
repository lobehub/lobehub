export interface ImageOverlayInput {
  /** Download percent of a measured remote load; undefined when not measured. */
  downloadProgress?: number;
  hasPlaceholder: boolean;
  /** The `<img>` finished loading (or gave up). */
  loaded: boolean;
  uploadFailed?: boolean;
  /** Upload percent while the image is still uploading; undefined otherwise. */
  uploadProgress?: number;
}

export interface ImageOverlay {
  failed: boolean;
  /** Ring fill in percent, or undefined for no ring. */
  ringPercent?: number;
  /** Paint the blurred placeholder. */
  showPlaceholder: boolean;
  /** Whether the overlay layer is shown at all; when it turns false it fades out. */
  visible: boolean;
}

/**
 * What an image draws over itself:
 * - while uploading, a ring that fills with the upload;
 * - while a remote image downloads, the blurred placeholder and a ring that empties as the
 *   bytes arrive (the reverse of the upload ring, so an arriving image never looks like one
 *   still being sent);
 * - a failed upload, a failure mark.
 * Once the image is loaded and nothing is uploading, the layer fades out.
 */
export const getImageOverlay = ({
  downloadProgress,
  hasPlaceholder,
  loaded,
  uploadFailed,
  uploadProgress,
}: ImageOverlayInput): ImageOverlay => {
  if (uploadFailed)
    return { failed: true, showPlaceholder: !loaded && hasPlaceholder, visible: true };

  if (uploadProgress !== undefined && uploadProgress < 100) {
    return {
      failed: false,
      ringPercent: Math.max(0, uploadProgress),
      showPlaceholder: !loaded && hasPlaceholder,
      visible: true,
    };
  }

  if (loaded) return { failed: false, showPlaceholder: false, visible: false };

  return {
    failed: false,
    ringPercent: downloadProgress === undefined ? undefined : 100 - downloadProgress,
    showPlaceholder: hasPlaceholder,
    visible: hasPlaceholder || downloadProgress !== undefined,
  };
};
