import { describe, expect, it } from 'vitest';

import { deviceUnlockCredKey, isDeviceUnlockCredKey } from './deviceUnlock';

describe('deviceUnlockCredKey', () => {
  it('keeps a device id within the key alphabet the vault generates', () => {
    expect(deviceUnlockCredKey('Mac_Studio.01')).toBe('lobehub-device-unlock-mac-studio-01');
  });

  it('recognises its own keys however an agent spells them', () => {
    expect(isDeviceUnlockCredKey(deviceUnlockCredKey('abc'))).toBe(true);
    expect(isDeviceUnlockCredKey('  LOBEHUB-DEVICE-UNLOCK-abc')).toBe(true);
    expect(isDeviceUnlockCredKey('github-token-x7k2m9')).toBe(false);
  });
});
