import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';
import type { SimulatorInput, VideoStreamEvent } from '@lobechat/electron-mac-stream';

import { hidUsageForCode } from '../input/hidUsages';

/** The display a foldable shows its picture on. */
export type SimulatorPanel = Omit<Extract<VideoStreamEvent, { type: 'panel' }>, 'type'>;

/** Applies a validated viewer input message to a Simulator; mouse input has no Simulator meaning. */
export const applySimulatorInput = (
  input: SimulatorInput,
  message: InputMessage,
  panel?: SimulatorPanel,
) => {
  switch (message.t) {
    case 'touch': {
      const points = panel?.sideways
        ? message.points.map(({ x, y }) => ({ x: y, y: 1 - x }))
        : message.points;
      input.touch(message.phase, points, panel?.screenId);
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
