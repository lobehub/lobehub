import { useCallback } from 'react';

import { cutOutAvatarArtwork, cutOutFullBodyArtwork, type Rgb } from '@/services/artworkGeneration';
import { useFileStore } from '@/store/file';

/**
 * Image models return an opaque JPEG, so generated character artwork is cut out
 * and re-uploaded as a transparent PNG before it is stored — surfaces composite
 * the avatar and the full body over their own backgrounds. A failed cut-out or
 * upload keeps the original artwork rather than blocking the result.
 */
export const useTransparentArtwork = () => {
  const uploadWithProgress = useFileStore((s) => s.uploadWithProgress);

  const upload = useCallback(
    async (url: string, cutOut: (url: string) => Promise<File | undefined>) => {
      const file = await cutOut(url);
      if (!file) return url;

      try {
        const result = await uploadWithProgress({ file, ref: { kind: 'agent', type: 'avatar' } });

        return result?.url || url;
      } catch (error) {
        console.error('Failed to upload the transparent artwork:', error);

        return url;
      }
    },
    [uploadWithProgress],
  );

  const toTransparentAvatar = useCallback(
    (url: string, options?: { fixedBackdrop?: Rgb }) =>
      upload(url, (source) => cutOutAvatarArtwork(source, options)),
    [upload],
  );
  const toTransparentFullBody = useCallback(
    (url: string, options?: { fixedBackdrop?: Rgb }) =>
      upload(url, (source) => cutOutFullBodyArtwork(source, options)),
    [upload],
  );

  return { toTransparentAvatar, toTransparentFullBody };
};
