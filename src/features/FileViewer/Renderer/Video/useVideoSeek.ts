import { useEffect, useRef } from 'react';

import { type VideoSeek } from '../../videoTimestamp';

export interface VideoResume {
  paused: boolean;
  position: number;
  seek?: VideoSeek;
}

export const useVideoSeek = (
  fileId: string,
  url: string | null,
  seek?: VideoSeek,
  resume?: VideoResume,
) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = ref.current;
    if (!player || !url || player.error) return;
    const restore = resume && resume.seek === seek && resume.position > 0 ? resume : undefined;
    if (!restore && !seek) return;
    const jump = () => {
      // Keep the lead-in so the first spoken word is audible.
      player.currentTime = restore
        ? Math.min(restore.position, player.duration)
        : Math.max(0, Math.min(seek!.startTime, player.duration) - 2);
      if (restore?.paused) return;
      // Some webviews require another gesture. Leave the controls at the requested position.
      void player.play().catch(() => {});
    };
    if (player.readyState >= 1) jump();
    else player.addEventListener('loadedmetadata', jump, { once: true });
    return () => player.removeEventListener('loadedmetadata', jump);
  }, [fileId, seek, url, resume]);

  return ref;
};
