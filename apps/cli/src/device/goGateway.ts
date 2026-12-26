import {
  type GatewayClientOptions,
  type GoGatewayCredential,
  requestGoGatewayTicket,
} from '@lobechat/device-gateway-client';

/**
 * How a `GatewayClient` logs in to the Go device gateway: every dial brings a new ticket of the
 * server. Only an endpoint with `engine: 'go-v1'` takes it, which the server names when it has no
 * other device gateway.
 *
 * @param getAuth the account login, refreshed when it is about to expire
 */
export const goGatewayLogin = ({
  deviceId,
  getAuth,
  workspaceId,
}: {
  deviceId: string;
  getAuth: () => GoGatewayCredential | Promise<GoGatewayCredential>;
  workspaceId?: string;
}): Pick<GatewayClientOptions, 'deviceId' | 'getToken' | 'requireFreshToken' | 'tokenType'> => ({
  deviceId,
  getToken: async () =>
    requestGoGatewayTicket(await getAuth(), { deviceId, kind: 'device' }, workspaceId),
  // The gateway takes nothing but tickets, so a failed request must not send the login.
  requireFreshToken: true,
  tokenType: 'jwt',
});
