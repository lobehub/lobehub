import type { DeviceGatewayEndpoint } from '@lobechat/device-gateway-client';

import type { resolveToken } from '../../auth/resolveToken';
import { goGatewayLogin } from '../../device/goGateway';
import { createMainGatewayTokenGetter } from './tokenFreshness';

type Auth = Awaited<ReturnType<typeof resolveToken>>;

/**
 * Client options for a server whose only device gateway is the Go one; nothing for any other
 * server. The account login is kept fresh in `account`, which every connection shares.
 */
export const createGoLogin = (
  endpoint: Partial<DeviceGatewayEndpoint>,
  account: { getAuth: () => Auth; setAuth: (next: Auth) => void },
) => {
  const refresh = createMainGatewayTokenGetter({
    ...account,
    getConnectToken: () => account.getAuth().token,
    setConnectToken: () => {},
  });
  return (deviceId?: string, workspaceId?: string) =>
    endpoint.engine === 'go-v1' &&
    !!deviceId &&
    goGatewayLogin({
      deviceId,
      getAuth: async () => {
        if (!(await refresh())) throw new Error('The account login has expired');
        return account.getAuth();
      },
      workspaceId,
    });
};
