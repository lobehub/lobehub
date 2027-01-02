/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const supported = ['darwin', 'linux', 'win32'].includes(process.platform);

module.exports = {
  native:
    supported && process.type !== 'renderer'
      ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
      : null,
};
