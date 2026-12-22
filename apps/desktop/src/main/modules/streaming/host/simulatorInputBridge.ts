import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';
import type { SimulatorInput } from '@lobechat/electron-mac-stream';

import { hidUsageForCode } from '../input/hidUsages';

/** Applies a validated viewer input message to a Simulator; mouse input has no Simulator meaning. */
export const applySimulatorInput = (input: SimulatorInput, message: InputMessage) => {
  switch (message.t) {
    case 'touch': {
      input.touch(message.phase, message.points);
      break;
    }
    case 'button': {
      // `back` and `appSwitch` are Android's; a Simulator has no such buttons.
      if (message.name !== 'back' && message.name !== 'appSwitch') {
        input.button(message.name, message.phase);
      }
      break;
    }
    case 'key': {
      const usage = hidUsageForCode(message.code);
      if (usage !== undefined) input.key(usage, message.phase);
      break;
    }
  }
};
