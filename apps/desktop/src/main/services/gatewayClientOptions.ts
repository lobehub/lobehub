import type { DeviceGatewayEndpoint } from '@lobechat/device-gateway-client/endpoint';

import { isDev } from '@/const/env';
import type { createLogger } from '@/utils/logger';
import { getDesktopUserAgent } from '@/utils/user-agent';

import { goGatewayLogin } from './gatewayGoLogin';

interface GatewayClientParams {
  connectionId: string;
  deviceId: string;
  getPersonalToken: () => Promise<string | null>;
  logger: ReturnType<typeof createLogger>;
  token: string;
  workspaceId?: string;
}

/** The client options the personal connection and a workspace share connection have in common. */
export const gatewayClientOptions = (
  session: { endpoint: DeviceGatewayEndpoint; serverUrl: string },
  { getPersonalToken, ...connection }: GatewayClientParams,
) => ({
  ...connection,
  channel: isDev ? 'desktop-dev' : 'desktop',
  gatewayUrl: session.endpoint.url,
  serverUrl: session.serverUrl,
  userAgent: getDesktopUserAgent(),
  ...goGatewayLogin(session, getPersonalToken, connection.deviceId, connection.workspaceId),
});
