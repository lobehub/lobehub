import { ChatErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { readDevicePoolUnavailable } from './devicePoolUnavailable';

describe('readDevicePoolUnavailable', () => {
  it('reads the pool and reason of a device pool error', () => {
    expect(
      readDevicePoolUnavailable({
        body: { code: 'DEVICE_POOL_UNAVAILABLE', detail: 'x', poolId: 'dp-1', reason: 'no-login' },
        message: 'm',
        type: ChatErrorType.DevicePoolUnavailable,
      }),
    ).toEqual({ code: 'DEVICE_POOL_UNAVAILABLE', poolId: 'dp-1', reason: 'no-login' });
  });

  it('leaves other errors and pool errors it cannot read to the generic card', () => {
    expect(
      readDevicePoolUnavailable({
        body: { code: 'ACCOUNT_POOL_UNAVAILABLE', reason: 'offline' },
        message: 'm',
        type: ChatErrorType.AccountPoolUnavailable,
      }),
    ).toBeUndefined();
    expect(
      readDevicePoolUnavailable({
        body: { code: 'DEVICE_POOL_UNAVAILABLE', reason: 'unknown-reason' },
        message: 'm',
        type: ChatErrorType.DevicePoolUnavailable,
      }),
    ).toBeUndefined();
    expect(readDevicePoolUnavailable(undefined)).toBeUndefined();
  });
});
