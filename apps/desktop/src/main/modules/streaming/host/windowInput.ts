import type { DisplayInput, ScreenFrame } from '@lobechat/electron-mac-stream';

/**
 * Display input for one streamed window: points are 0..1 of the window's picture, mapped onto the
 * main display where the window is at the moment of each event, since it may have moved. A press
 * first brings the window to the front, as a click on it would; pointer input for a window that
 * is gone is dropped.
 */
export const windowInput = (
  input: DisplayInput,
  deps: { display: ScreenFrame; focus: () => void; frame: () => ScreenFrame | null },
): DisplayInput => {
  const { display } = deps;
  const map = (x: number, y: number) => {
    const frame = deps.frame();
    if (!frame) return;
    return {
      x: (frame.x + x * frame.width - display.x) / display.width,
      y: (frame.y + y * frame.height - display.y) / display.height,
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
