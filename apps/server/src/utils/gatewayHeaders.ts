import { CLIENT_VERSION_HEADER, CURRENT_VERSION } from '@lobechat/const';

import { gatewayEnv } from '@/envs/gateway';

/** Carries `GATEWAY_REQUEST_SECRET`; a proxy in front of the gateways matches on it. */
export const GATEWAY_REQUEST_SECRET_HEADER = 'x-lobe-gateway-secret';

/**
 * What this server says about itself on every gateway request, besides the service token:
 *
 * - its version, because the device gateway can refuse callers that name none (HTTP 426);
 * - `GATEWAY_REQUEST_SECRET` when configured, so a proxy in front of the gateways can exempt it
 *   from bot and rate rules aimed at outside clients.
 *
 * Neither authenticates the request: the gateways still check the service token.
 */
export const gatewayCallerHeaders = (): Record<string, string> => {
  const secret = gatewayEnv.GATEWAY_REQUEST_SECRET;
  return {
    [CLIENT_VERSION_HEADER]: CURRENT_VERSION,
    ...(secret && { [GATEWAY_REQUEST_SECRET_HEADER]: secret }),
  };
};

/** @deprecated Use {@link gatewayCallerHeaders}. Kept for Cloud code that imports this name. */
export const gatewaySecretHeaders = gatewayCallerHeaders;

/** Headers every server request to an agent, device or message gateway carries. */
export const gatewayRequestHeaders = (serviceToken: string): Record<string, string> => ({
  Authorization: `Bearer ${serviceToken}`,
  ...gatewayCallerHeaders(),
});
