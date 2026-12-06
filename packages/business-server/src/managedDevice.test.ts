import { describe, expect, it } from 'vitest';

import {
  exchangeManagedDeviceToken,
  getEnvironmentBuildLogs,
  getEnvironmentBuildStatus,
  MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED,
  managedDeviceProvider,
  onManagedDeviceRemoved,
} from './managedDevice';

describe('managedDevice business-server default slot', () => {
  it('reports managed cloud devices as unavailable by default', async () => {
    expect(await managedDeviceProvider.isAvailable()).toBe(false);
    expect(await managedDeviceProvider.listStates({ userId: 'user-1' })).toEqual({});
    await expect(
      managedDeviceProvider.wake({ userId: 'user-1' }, 'dev-1'),
    ).resolves.toBeUndefined();
    expect(await exchangeManagedDeviceToken({ deviceId: 'dev-1', secret: 'secret' })).toEqual({
      status: 'unavailable',
    });
    await expect(
      onManagedDeviceRemoved({ deviceId: 'dev-1', userId: 'user-1' }),
    ).resolves.toBeUndefined();
  });

  it('rejects getEnvironmentBuildStatus with unsupported error by default', async () => {
    await expect(getEnvironmentBuildStatus({ userId: 'user-1' }, 'build-123')).rejects.toThrow(
      MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED,
    );
  });

  it('rejects getEnvironmentBuildLogs with unsupported error by default', async () => {
    await expect(
      getEnvironmentBuildLogs({ userId: 'user-1', workspaceId: 'ws-1' }, 'build-123', {
        limitBytes: 4096,
        logOffset: '0',
      }),
    ).rejects.toThrow(MANAGED_DEVICE_ENV_BUILD_UNSUPPORTED);
  });
});
