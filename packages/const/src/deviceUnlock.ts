const DEVICE_UNLOCK_CRED_PREFIX = 'lobehub-device-unlock-';

// The Vault entry holding a Mac's login password for remote view. It unlocks a physical machine,
// so every agent-facing path (discovery, injection, managed device commands) refuses keys with this
// prefix; only the stream viewer reads it.
export const deviceUnlockCredKey = (deviceId: string) =>
  `${DEVICE_UNLOCK_CRED_PREFIX}${deviceId.toLowerCase().replaceAll(/[^\da-z]+/g, '-')}`;

export const isDeviceUnlockCredKey = (key: string) =>
  key.trim().toLowerCase().startsWith(DEVICE_UNLOCK_CRED_PREFIX);

export const DEVICE_UNLOCK_CRED_VALUE = 'MAC_LOGIN_PASSWORD';
