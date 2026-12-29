/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const binding =
  process.platform === 'win32' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const isSupported = () => !!binding;

const raiseTimerResolution = () => (binding ? binding.raiseTimerResolution() : false);

module.exports = { isSupported, raiseTimerResolution };
