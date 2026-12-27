import { type RefObject, useEffect, useState } from 'react';

import { cursorPlacement, pictureWidth } from './client/remoteCursor';
import type { ViewerSnapshot } from './client/ViewerClient';
import { isDesktopValue } from './client/viewerState';

// The Mac's own cursor is left out of the captured picture; this pointer takes its shape instead,
// scaled to the picture, so it moves without the round trip and still shows a hand or an I-beam.
export const useRemoteCursor = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  snapshot: ViewerSnapshot,
) => {
  const cursor = isDesktopValue(snapshot.streaming) ? snapshot.cursor : undefined;
  const resolution = snapshot.stats.resolution;
  const [box, setBox] = useState<{ height: number; width: number }>();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() =>
      setBox({ height: canvas.clientHeight, width: canvas.clientWidth }),
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvasRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!cursor || !resolution || !box?.width || !box.height) {
      canvas.style.cursor = '';
      return;
    }
    const placement = cursorPlacement(cursor, pictureWidth(box, resolution));
    let active = true;
    const image = new Image();
    image.src = cursor.url;
    image
      .decode()
      .then(() => {
        if (!active) return;
        const scaled = document.createElement('canvas');
        scaled.width = placement.width;
        scaled.height = placement.height;
        scaled.getContext('2d')?.drawImage(image, 0, 0, placement.width, placement.height);
        canvas.style.cursor = `url(${scaled.toDataURL()}) ${placement.hotX} ${placement.hotY}, auto`;
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [box, canvasRef, cursor, resolution]);

  useEffect(
    () => () => {
      if (canvasRef.current) canvasRef.current.style.cursor = '';
    },
    [canvasRef],
  );
};
