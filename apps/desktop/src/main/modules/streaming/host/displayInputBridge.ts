import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';
import type { DisplayInput } from '@lobechat/electron-mac-stream';

import { macKeyCodeForCode } from '../input/keycodes';

/**
 * Applies a validated viewer input message to the main display. A one-finger touch (a touchscreen
 * viewer) drives the left mouse button; Simulator hardware buttons have no meaning here. Keys go
 * through `keyCodeForCode`: macOS virtual key codes on a Mac, scan codes on Windows.
 */
export const applyDisplayInput = (
  input: DisplayInput,
  message: InputMessage,
  keyCodeForCode: (code: string) => number | undefined = macKeyCodeForCode,
) => {
  switch (message.t) {
    case 'mouse': {
      input.button(message.button, message.phase, message.x, message.y);
      break;
    }
    case 'mouse-move': {
      input.move(message.x, message.y);
      break;
    }
    case 'wheel': {
      input.wheel(message.dx, message.dy, message.x, message.y);
      break;
    }
    case 'key': {
      const keyCode = keyCodeForCode(message.code);
      if (keyCode !== undefined) input.key(keyCode, message.phase);
      break;
    }
    case 'touch': {
      const [point] = message.points;
      if (message.phase === 'move') input.move(point.x, point.y);
      else input.button('left', message.phase, point.x, point.y);
      break;
    }
  }
};
