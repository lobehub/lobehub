import { useEffect, useRef } from 'react';

import { type VideoSeek } from '../../videoTimestamp';

export const useVideoSeek = (fileId: string, url: string | null, seek?: VideoSeek) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = ref.current;
    if (!player || !url || !seek || player.error) return;
    const jump = () => {
      // Keep the lead-in so the first spoken word is audible.
      player.currentTime = Math.max(0, Math.min(seek.startTime, player.duration) - 2);
      // Some webviews require another gesture. Leave the controls at the requested position.
      void player.play().catch(() => {});
    };
    if (player.readyState >= 1) jump();
    else player.addEventListener('loadedmetadata', jump, { once: true });
    return () => player.removeEventListener('loadedmetadata', jump);
  }, [fileId, seek, url]);

  return ref;
};
