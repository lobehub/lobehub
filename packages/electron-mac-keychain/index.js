/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

// Both apps are signed by team 4684H589ZU and declare this group in `keychain-access-groups`.
const ACCESS_GROUP = '4684H589ZU.com.lobehub.device-secret';
const ITEM = ['com.lobehub.device-secret', 'identity-seed', ACCESS_GROUP];

const SUCCESS = 0;
const DUPLICATE_ITEM = -25299;
const ITEM_NOT_FOUND = -25300;
const MISSING_ENTITLEMENT = -34018;

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

const check = (action, status) => {
  if (status !== SUCCESS)
    throw new Error(`Could not ${action} the shared device identity (OSStatus ${status})`);
};

// The addon loads on any macOS build, so only an actual read tells whether this build may use the
// group. Every other failure (e.g. a locked keychain) throws: treating it as "empty" or
// "unavailable" would silently give the device another identity.
const readSeed = () => {
  if (!binding) return { state: 'unavailable' };
  const result = binding.read(...ITEM);
  if (typeof result !== 'number') return { seed: result, state: 'found' };
  if (result === ITEM_NOT_FOUND) return { state: 'empty' };
  if (result === MISSING_ENTITLEMENT) return { state: 'unavailable' };
  return check('read', result);
};

const addSeed = (seed) => {
  const status = binding.add(...ITEM, Buffer.from(seed));
  if (status !== DUPLICATE_ITEM) check('store', status);
};

const writeSeed = (seed) => check('replace', binding.write(...ITEM, Buffer.from(seed)));

module.exports = { addSeed, readSeed, writeSeed };
