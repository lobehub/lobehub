import { ChatErrorType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeUnavailableManagedDevice } from './managedDeviceUnavailable';

const provider = vi.hoisted(() => ({
  reason: (async () => undefined) as () => Promise<string | undefined>,
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { describeUnavailable: () => provider.reason() },
}));

const scope = { userId: 'u1' };

describe('describeUnavailableManagedDevice', () => {
  beforeEach(() => {
    provider.reason = async () => undefined;
  });

  it('maps an ended service to its dedicated error', async () => {
    provider.reason = async () => 'ended';
    await expect(describeUnavailableManagedDevice(scope, 'd1')).resolves.toMatchObject({
      errorType: ChatErrorType.ManagedDeviceEnded,
    });
  });

  it('maps a frozen service to its dedicated error', async () => {
    provider.reason = async () => 'frozen';
    await expect(describeUnavailableManagedDevice(scope, 'd1')).resolves.toMatchObject({
      errorType: ChatErrorType.ManagedDeviceFrozen,
    });
  });

  it('keeps the generic answer for a device it does not know', async () => {
    await expect(describeUnavailableManagedDevice(scope, 'd1')).resolves.toBeUndefined();
  });

  it('keeps the generic answer when the lookup fails', async () => {
    provider.reason = async () => {
      throw new Error('db down');
    };
    await expect(describeUnavailableManagedDevice(scope, 'd1')).resolves.toBeUndefined();
  });
});
