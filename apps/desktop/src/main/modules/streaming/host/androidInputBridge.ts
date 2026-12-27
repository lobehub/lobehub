import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';

import type { AndroidInput } from '../sources/android/androidStream';

/** Wheel pixels the viewer reports per click; Android scrolls in clicks. */
const WHEEL_PIXELS_PER_CLICK = 100;

/**
 * Applies a validated viewer input message to a phone: touches as fingers, the hardware buttons
 * (Siri has no Android meaning), physical keys as key events and the wheel as scrolling.
 */
export const applyAndroidInput = (input: AndroidInput, message: InputMessage) => {
  switch (message.t) {
    case 'touch': {
      input.touch(message.phase, message.points);
      break;
    }
    case 'button': {
      if (message.name !== 'siri') input.button(message.name, message.phase);
      break;
    }
    case 'key': {
      input.key(message.code, message.phase);
      break;
    }
    case 'wheel': {
      input.scroll(
        message,
        -message.dx / WHEEL_PIXELS_PER_CLICK,
        -message.dy / WHEEL_PIXELS_PER_CLICK,
      );
      break;
    }
  }
};
