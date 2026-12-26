import type { DisplayInput, ScreenFrame } from '@lobechat/electron-mac-stream';

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Display input for one streamed window: points are 0..1 of the window's picture, mapped to the
 * global point where the window is at the moment of each event, on whichever display, since it may
 * have moved. `input` must take global points. A press first brings the window to the front, as a
 * click on it would; pointer input for a window that is gone is dropped.
 */
export const windowInput = (
  input: DisplayInput,
  deps: { focus: () => void; frame: () => ScreenFrame | null },
): DisplayInput => {
  const map = (x: number, y: number) => {
    const frame = deps.frame();
    if (!frame) return;
    // The far edge minus one point: the edge itself belongs to whatever is next to the window.
    return {
      x: frame.x + clamp01(x) * (frame.width - 1),
      y: frame.y + clamp01(y) * (frame.height - 1),
    };
  };
  return {
    button: (name, phase, x, y) => {
      const point = map(x, y);
      if (!point) return;
      if (phase === 'down') deps.focus();
      input.button(name, phase, point.x, point.y);
    },
    close: () => input.close(),
    key: (keyCode, phase) => input.key(keyCode, phase),
    move: (x, y) => {
      const point = map(x, y);
      if (point) input.move(point.x, point.y);
    },
    wheel: (dx, dy, x, y) => {
      const point = map(x, y);
      if (point) input.wheel(dx, dy, point.x, point.y);
    },
  };
};
