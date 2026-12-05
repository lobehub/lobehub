import { useEffect, useMemo, useState } from 'react';

import {
  downloadImageWithProgress,
  getCachedImageObjectUrl,
  shouldTrackImageDownload,
} from './imageDownload';

interface ImageSourceState {
  /** Download percent while a measured download runs. */
  progress?: number;
  src?: string;
  url?: string;
}

/**
 * The `src` an image renders: its own URL for plain `<img>` loading, or — for a large remote
 * image — an object URL fetched as a measured stream, with `progress` reported meanwhile. A
 * failed stream falls back to the URL itself, so `<img onError>` still sees an expired link.
 */
export const useImageSource = ({
  height,
  url,
  width,
}: {
  height?: number;
  url?: string;
  width?: number;
}): { progress?: number; src?: string; tracking: boolean } => {
  const initial = useMemo<ImageSourceState & { tracking: boolean }>(() => {
    const cached = url ? getCachedImageObjectUrl(url) : undefined;
    if (cached) return { src: cached, tracking: false, url };
    if (!shouldTrackImageDownload({ height, url, width }))
      return { src: url, tracking: false, url };
    return { progress: 0, tracking: true, url };
  }, [height, url, width]);

  const [state, setState] = useState<ImageSourceState>(initial);
  const current = state.url === url ? state : initial;

  useEffect(() => {
    setState(initial);
    if (!initial.tracking || !url) return;

    const controller = new AbortController();
    downloadImageWithProgress(url, {
      onProgress: (progress) => {
        if (!controller.signal.aborted) setState({ progress, url });
      },
      signal: controller.signal,
    }).then(
      (objectUrl) => {
        if (!controller.signal.aborted) setState({ src: objectUrl, url });
      },
      () => {
        if (!controller.signal.aborted) setState({ src: url, url });
      },
    );

    return () => controller.abort();
  }, [initial, url]);

  return {
    progress: initial.tracking && current.src === undefined ? current.progress : undefined,
    src: current.src,
    tracking: initial.tracking,
  };
};
