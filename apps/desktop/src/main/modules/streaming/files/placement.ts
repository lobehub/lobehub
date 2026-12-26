import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';
import type { ScreenFrame } from '@lobechat/electron-mac-stream';

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The global point at `point` (0..1) of what is streamed, whose frame is in global points. The far
 * edge minus one point, as for input: the edge itself belongs to whatever is next to it.
 */
export const pointInFrame = (frame: ScreenFrame, point: { x: number; y: number }) => ({
  x: frame.x + clamp01(point.x) * (frame.width - 1),
  y: frame.y + clamp01(point.y) * (frame.height - 1),
});

/** The part of `inner` (global points) that lies on `frame`, as 0..1 of the frame. */
const rectInFrame = (frame: ScreenFrame, inner: ScreenFrame) => {
  const x = clamp01((inner.x - frame.x) / frame.width);
  const y = clamp01((inner.y - frame.y) / frame.height);
  return {
    height: clamp01((inner.y + inner.height - frame.y) / frame.height) - y,
    width: clamp01((inner.x + inner.width - frame.x) / frame.width) - x,
    x,
    y,
  };
};

type DropTarget = Extract<ControlMessage, { type: 'drop-target' }>;

/**
 * Where files let go at `point` of the picture would land: the window on top there, or the desktop.
 * Nothing is droppable for a viewer that may not use the desktop, or when nothing is streamed.
 */
export const dropTargetFor = ({
  allowed,
  frame,
  point,
  windowAt,
}: {
  allowed: boolean;
  frame: ScreenFrame | null;
  point: { x: number; y: number };
  windowAt: (x: number, y: number) => { app: string; frame: ScreenFrame } | null;
}): DropTarget => {
  if (!allowed || !frame) return { droppable: false, type: 'drop-target' };
  const global = pointInFrame(frame, point);
  const window = windowAt(global.x, global.y);
  if (!window) return { droppable: true, type: 'drop-target' };
  return {
    ...(window.app ? { app: window.app.slice(0, 256) } : {}),
    droppable: true,
    rect: rectInFrame(frame, window.frame),
    type: 'drop-target',
  };
};
