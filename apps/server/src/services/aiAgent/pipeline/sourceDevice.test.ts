import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveSourceDevice } from './sourceDevice';

const findByDeviceId = vi.fn();

vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findByDeviceId = findByDeviceId;
  },
}));

const deps = { db: {} as any, userId: 'user-1' };

describe('resolveSourceDevice', () => {
  beforeEach(() => {
    findByDeviceId.mockReset();
  });

  it('returns nothing when no device id was sent', async () => {
    expect(await resolveSourceDevice(deps, undefined)).toBeUndefined();
    expect(findByDeviceId).not.toHaveBeenCalled();
  });

  it('keeps a device registered to the sender, preferring its alias', async () => {
    findByDeviceId.mockResolvedValue({
      deviceId: 'dev-1',
      friendlyName: 'Work Mac',
      hostname: 'arvins-mbp',
      platform: 'darwin',
    });
    expect(await resolveSourceDevice(deps, 'dev-1')).toEqual({
      id: 'dev-1',
      name: 'Work Mac',
      platform: 'darwin',
    });
  });

  it('falls back to the hostname without an alias', async () => {
    findByDeviceId.mockResolvedValue({ deviceId: 'dev-1', hostname: 'arvins-mbp' });
    expect(await resolveSourceDevice(deps, 'dev-1')).toEqual({ id: 'dev-1', name: 'arvins-mbp' });
  });

  it('drops a device the sender does not own', async () => {
    findByDeviceId.mockResolvedValue(undefined);
    expect(await resolveSourceDevice(deps, 'someone-elses')).toBeUndefined();
  });

  it('never fails the send when the lookup throws', async () => {
    findByDeviceId.mockRejectedValue(new Error('db down'));
    expect(await resolveSourceDevice(deps, 'dev-1')).toBeUndefined();
  });
});
