import { TRPCClientError } from '@trpc/client';
import { describe, expect, it, vi } from 'vitest';

import {
  MANAGED_DEVICE_NOT_ENABLED_MESSAGE,
  managedDeviceProcedureNotSupportedMessage,
  wrapManagedDeviceApi,
} from './managedDevice';

const trpcNotFound = (path: string) =>
  new TRPCClientError(`No procedure found on path "${path}"`, {
    result: {
      error: { data: { code: 'NOT_FOUND', path }, message: `No procedure found on path "${path}"` },
    },
  });

describe('wrapManagedDeviceApi', () => {
  it('forwards calls to underlying tRPC device procedures', async () => {
    const createCloudDevice = {
      mutate: vi.fn().mockResolvedValue({
        data: { deviceId: 'dev-1', friendlyName: 'Cloud #1' },
        message: 'Created',
        success: true,
      }),
      query: vi.fn(),
    };
    const api = wrapManagedDeviceApi({ createCloudDevice });
    const res = await api.createCloudDevice.mutate({
      deviceClass: 'linux-elastic',
      displayName: 'Cloud #1',
      requestId: '00000000-0000-4000-8000-000000000001',
      scope: 'personal',
    });
    expect(res.data.deviceId).toBe('dev-1');
    expect(createCloudDevice.mutate).toHaveBeenCalledTimes(1);
  });

  it('reports server-not-enabled when probe procedure also returns NOT_FOUND', async () => {
    const api = wrapManagedDeviceApi({
      createCloudDevice: {
        mutate: vi.fn().mockRejectedValue(trpcNotFound('device.createCloudDevice')),
        query: vi.fn(),
      },
      getCloudDeviceAvailability: {
        mutate: vi.fn(),
        query: vi.fn().mockRejectedValue(trpcNotFound('device.getCloudDeviceAvailability')),
      },
    });
    await expect(
      api.createCloudDevice.mutate({
        deviceClass: 'linux-elastic',
        displayName: 'Cloud #1',
        requestId: '00000000-0000-4000-8000-000000000001',
        scope: 'personal',
      }),
    ).rejects.toThrow(MANAGED_DEVICE_NOT_ENABLED_MESSAGE);
  });

  it('reports procedure-not-supported when probe succeeds but procedure is missing', async () => {
    const api = wrapManagedDeviceApi({
      getCloudDeviceAvailability: {
        mutate: vi.fn(),
        query: vi.fn().mockResolvedValue({ allowed: true, available: true, planRequired: false }),
      },
      resizeCloudDevice: {
        mutate: vi.fn().mockRejectedValue(trpcNotFound('device.resizeCloudDevice')),
        query: vi.fn(),
      },
    });
    await expect(
      api.resizeCloudDevice.mutate({
        deviceId: '00000000-0000-4000-8000-000000000002',
        scope: 'personal',
        size: 'large',
      }),
    ).rejects.toThrow(managedDeviceProcedureNotSupportedMessage('resizeCloudDevice'));
  });
});
