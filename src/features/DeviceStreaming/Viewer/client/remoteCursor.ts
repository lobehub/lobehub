import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';

// Chromium ignores a cursor image larger than 128 × 128.
const MAX_CURSOR_PX = 128;

export type RemoteCursor = Pick<
  Extract<ControlMessage, { type: 'cursor' }>,
  'height' | 'hotX' | 'hotY' | 'sourceWidth' | 'width'
> & { url: string };

export const pictureWidth = (
  box: { height: number; width: number },
  frame: { height: number; width: number },
) => Math.min(box.width, (box.height * frame.width) / frame.height);

export const cursorPlacement = (
  cursor: Omit<RemoteCursor, 'url'>,
  shownWidth: number,
): { height: number; hotX: number; hotY: number; width: number } => {
  const scale = shownWidth / cursor.sourceWidth;
  const fit = Math.min(1, MAX_CURSOR_PX / (Math.max(cursor.width, cursor.height) * scale));
  const factor = scale * fit;
  const width = Math.max(1, Math.round(cursor.width * factor));
  const height = Math.max(1, Math.round(cursor.height * factor));
  return {
    height,
    hotX: Math.min(width - 1, Math.round(cursor.hotX * factor)),
    hotY: Math.min(height - 1, Math.round(cursor.hotY * factor)),
    width,
  };
};
