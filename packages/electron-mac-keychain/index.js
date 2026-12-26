/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

const SERVICE = 'com.lobehub.device-secret';

const SUCCESS = 0;
const DUPLICATE_ITEM = -25299;
const ITEM_NOT_FOUND = -25300;
const MISSING_ENTITLEMENT = -34018;

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

// `<team>.com.lobehub.device-secret`. The team comes from APPLE_TEAM_ID when electron-builder signs
// the app; reading it back from the signature keeps core OTA builds, which do not get that
// variable, on the same group.
const accessGroup = binding?.accessGroups().find((group) => group.endsWith(`.${SERVICE}`));
const ITEM = [SERVICE, 'identity-seed', accessGroup];

const check = (action, status) => {
  if (status !== SUCCESS)
    throw new Error(`Could not ${action} the shared device identity (OSStatus ${status})`);
};

// The addon loads on any macOS build, also one not signed for the group. Failures other than a
// missing permission (e.g. a locked keychain) throw: treating them as "empty" or "unavailable"
// would silently give the device another identity.
const readSeed = () => {
  if (!accessGroup) return { state: 'unavailable' };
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
