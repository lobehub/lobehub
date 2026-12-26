/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const { loadNativeBinding } = require('@lobechat/napi-loader');

// Shared keychain access group carrying the device-secret signing identity. Both
// LobeHub and Lobot are signed by team 4684H589ZU and declare this group in
// `keychain-access-groups`, so one key serves both apps on a machine. The team
// prefix is fixed to the signing team; a build signed by another team cannot
// reach the group and callers fall back to per-app storage.
const ACCESS_GROUP = '4684H589ZU.com.lobehub.device-secret';
const SERVICE = 'com.lobehub.device-secret';
const ACCOUNT = 'identity-seed';

const binding =
  process.platform === 'darwin' && process.type !== 'renderer'
    ? loadNativeBinding({ dirname: __dirname, packageName: require('./package.json').name })
    : null;

/** Whether the shared keychain is usable on this build (signed macOS desktop). */
const isAvailable = () => !!binding;

/** The shared identity seed, or null when none is stored yet or the read failed. */
const readSeed = () => {
  if (!binding) return null;
  try {
    return binding.read(SERVICE, ACCOUNT, ACCESS_GROUP);
  } catch {
    return null;
  }
};

/**
 * Store the seed only if the group has none yet; never overwrites. Returns
 * whether this call created it. Race-safe for first-run create: a losing
 * concurrent call returns false and the caller re-reads the winner's seed.
 */
const addSeed = (seed) => {
  if (!binding) return false;
  try {
    return binding.add(SERVICE, ACCOUNT, ACCESS_GROUP, Buffer.from(seed));
  } catch {
    return false;
  }
};

/** Replace the stored seed (identity rotation). Returns whether it was saved. */
const writeSeed = (seed) => {
  if (!binding) return false;
  try {
    return binding.write(SERVICE, ACCOUNT, ACCESS_GROUP, Buffer.from(seed));
  } catch {
    return false;
  }
};

/** Remove the shared identity seed (identity rotation). */
const deleteSeed = () => {
  if (!binding) return false;
  try {
    return binding.remove(SERVICE, ACCOUNT, ACCESS_GROUP);
  } catch {
    return false;
  }
};

module.exports = { ACCESS_GROUP, addSeed, deleteSeed, isAvailable, readSeed, writeSeed };
