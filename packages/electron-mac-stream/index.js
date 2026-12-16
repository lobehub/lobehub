/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const isSupported = () => !!binding;

const openSimulatorStream = (options, handlers) => {
  if (!binding) throw new Error('Simulator streaming is only available on macOS');
  const onEvent = (json) => {
    let event;
    try {
      event = JSON.parse(json);
    } catch {
      return;
    }
    handlers.onEvent?.(event);
  };
  return new binding.SimulatorStream(options, handlers.onFrame, onEvent);
};

module.exports = { isSupported, openSimulatorStream };
