import { randomUUID } from 'node:crypto';

import {
  isLoopDeviceGateway,
  type LoopDeviceCredential,
  requestLoopTicket,
} from '@lobechat/device-gateway-client';

/** Resolve a new terminal for each session, including repeated bridge opens.
 * Signed account credentials stay on the configured application server.
 */
export const resolveLoopExec = async (
  auth: LoopDeviceCredential,
  options: { deviceId: string; gateway?: string; gatewayEngine?: string; workspaceId?: string },
) => {
  const setting = options.gatewayEngine ?? process.env.LOBEHUB_DEVICE_GATEWAY_ENGINE;
  if (!setting || !isLoopDeviceGateway(setting)) return;
  if (options.gateway)
    throw new Error(
      'Go terminal sessions discover the gateway from the application server. Remove --gateway.',
    );
  const issue = () =>
    requestLoopTicket(
      auth,
      {
        access: 'write',
        deviceId: options.deviceId,
        kind: 'terminal',
        terminalId: randomUUID(),
      },
      options.workspaceId,
    );
  const first = await issue();
  let available = true;
  return {
    gatewayUrl: first.gatewayUrl,
    getToken: async () => {
      const initial = available && first.expiresAtMs > Date.now() + 1000;
      available = false;
      const current = initial ? first : await issue();
      if (current.gatewayUrl !== first.gatewayUrl)
        throw new Error('Device gateway changed. Reopen the terminal.');
      return current.token;
    },
  };
};
