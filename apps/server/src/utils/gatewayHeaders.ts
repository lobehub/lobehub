import { gatewayEnv } from '@/envs/gateway';

/** Carries `GATEWAY_REQUEST_SECRET`; a proxy in front of the gateways matches on it. */
export const GATEWAY_REQUEST_SECRET_HEADER = 'x-lobe-gateway-secret';

/**
 * Marks a request as coming from this server, so a proxy in front of the gateways can exempt it
 * from bot and rate rules aimed at outside clients. Empty when the secret is not configured. It
 * does not authenticate the request: the gateways still check the service token.
 */
export const gatewaySecretHeaders = (): Record<string, string> => {
  const secret = gatewayEnv.GATEWAY_REQUEST_SECRET;
  return secret ? { [GATEWAY_REQUEST_SECRET_HEADER]: secret } : {};
};

/** Headers every server request to an agent, device or message gateway carries. */
export const gatewayRequestHeaders = (serviceToken: string): Record<string, string> => ({
  Authorization: `Bearer ${serviceToken}`,
  ...gatewaySecretHeaders(),
});
