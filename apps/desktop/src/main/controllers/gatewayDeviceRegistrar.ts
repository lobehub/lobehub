import type { App } from '@/core/App';
import DeviceSecretSrv from '@/services/deviceSecretSrv';

import { postDeviceRegistration } from './gatewayDeviceServerCalls';

type DeviceRegistrationInfo = Parameters<typeof postDeviceRegistration>[0];
type ServerAuth = Parameters<typeof postDeviceRegistration>[1];

/**
 * Persist this device to the server registry, then register its one-time secret identity so the
 * server can relay the requests it signs (`lh device secret ask`). The identity call is not
 * awaited: it may touch the keychain on first use, logs its own failures, and must never hold up
 * the gateway connection; the next connect registers it again.
 */
export const createDesktopDeviceRegistrar =
  (app: App) => async (info: DeviceRegistrationInfo, auth: ServerAuth) => {
    await postDeviceRegistration(info, auth);
    void app.getService(DeviceSecretSrv)?.registerIdentity(auth);
  };
