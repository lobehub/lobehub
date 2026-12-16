/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const isSupported = () => !!binding;

const parseEvents = (listener) => (json) => {
  let event;
  try {
    event = JSON.parse(json);
  } catch {
    return;
  }
  listener?.(event);
};

const requireBinding = () => {
  if (!binding) throw new Error('Simulator streaming is only available on macOS');
  return binding;
};

const openSimulatorStream = (options, handlers) =>
  new (requireBinding().SimulatorStream)(options, handlers.onFrame, parseEvents(handlers.onEvent));

// HID consumer-page usages dtuhidd accepts for hardware buttons (meta/idb SimulatorHIDButtonIdentity).
const SIMULATOR_BUTTONS = {
  home: 0x40,
  lock: 0x30,
  siri: 0xcf,
  volumeDown: 0xea,
  volumeUp: 0xe9,
};
const CONSUMER_PAGE = 0x0c;

const openSimulatorInput = (options, handlers = {}) => {
  const native = new (requireBinding().SimulatorInput)(options, parseEvents(handlers.onEvent));
  return {
    button: (name, phase) => {
      const usage = SIMULATOR_BUTTONS[name];
      if (usage === undefined) throw new Error(`Unknown Simulator button: ${name}`);
      native.button(CONSUMER_PAGE, usage, phase);
    },
    close: () => native.close(),
    key: (usage, phase) => native.key(usage, phase),
    touch: (phase, points) => native.touch(phase, points),
  };
};

module.exports = { isSupported, openSimulatorInput, openSimulatorStream };
