import { describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import { createDesktopDeviceRegistrar } from './gatewayDeviceRegistrar';
import { postDeviceRegistration } from './gatewayDeviceServerCalls';

vi.mock('./gatewayDeviceServerCalls', () => ({ postDeviceRegistration: vi.fn(async () => {}) }));
vi.mock('@/services/deviceSecretSrv', () => ({ default: class DeviceSecretSrv {} }));

const info = { deviceId: 'dev_1', hostname: 'mac', identitySource: 'machine', platform: 'darwin' };
const auth = { serverUrl: 'https://app.example.com', token: 'oidc' };

describe('createDesktopDeviceRegistrar', () => {
  it('registers the device, then its one-time secret identity', async () => {
    const registerIdentity = vi.fn(async () => {});
    const app = { getService: () => ({ registerIdentity }) } as unknown as App;

    await createDesktopDeviceRegistrar(app)(info, auth);

    expect(postDeviceRegistration).toHaveBeenCalledWith(info, auth);
    expect(registerIdentity).toHaveBeenCalledWith(auth);
  });

  it('does not wait for the identity registration', async () => {
    const registerIdentity = vi.fn(() => new Promise<void>(() => {}));
    const app = { getService: () => ({ registerIdentity }) } as unknown as App;

    await expect(createDesktopDeviceRegistrar(app)(info, auth)).resolves.toBeUndefined();
    expect(registerIdentity).toHaveBeenCalledOnce();
  });
});
