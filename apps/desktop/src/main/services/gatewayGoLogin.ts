import type { DeviceGatewayEndpoint } from '@lobechat/device-gateway-client/endpoint';
import { requestGoGatewayTicket } from '@lobechat/device-gateway-client/goTicket';

/**
 * Client options for a server that has no device gateway but the Go one: every dial takes a new
 * ticket of the server, and the login itself never reaches the gateway. Empty for any other
 * gateway.
 */
export const goGatewayLogin = (
  { endpoint, serverUrl }: { endpoint: DeviceGatewayEndpoint; serverUrl: string },
  getToken: () => Promise<string | null>,
  deviceId: string,
  workspaceId?: string,
) =>
  endpoint.engine === 'go-v1'
    ? {
        getToken: async () => {
          const token = await getToken();
          if (!token) throw new Error('No current login to ask a device ticket with');
          return requestGoGatewayTicket(
            { serverUrl, token, tokenType: 'jwt' },
            { deviceId, kind: 'device' },
            workspaceId,
          );
        },
        // The gateway takes nothing but tickets, so a failed request must not send the login.
        requireFreshToken: true,
        tokenType: 'jwt' as const,
      }
    : {};
