import {
  type DeviceGatewayEndpoint,
  type DeviceGatewayResolutionWithDefault,
  isLoopDeviceGateway,
  type IssueLoopDeviceTicket,
  requestLoopTicket,
} from '@lobechat/device-gateway-client';
import type { GatewayConnectionError } from '@lobechat/electron-client-ipc';

import { resolveFreshPersonalToken } from './gatewayTokenFreshness';

/**
 * The context a personal connection was opened in. Workspace share connections
 * reuse it, so every socket of one session talks to the same gateway on behalf
 * of the same account; anything resolved for an older session is discarded.
 */
export interface GatewaySession {
  /** `<serverKey>#<userId>`: scopes persisted workspace enrollments. */
  accountKey?: string;
  endpoint: DeviceGatewayEndpoint;
  serverKey: string;
  serverUrl: string;
  userId: string | null;
}

export const describeResolutionFailure = (
  resolution: Extract<DeviceGatewayResolutionWithDefault, { ok: false }>,
): GatewayConnectionError => {
  switch (resolution.reason) {
    case 'discovery_failed': {
      return { code: 'config_unavailable', detail: resolution.detail };
    }
    case 'invalid_advertised_url':
    case 'invalid_manual':
    case 'invalid_override': {
      return { code: 'invalid_gateway_url', detail: resolution.detail };
    }
  }
};

export const isDesktopLoopGateway = () =>
  isLoopDeviceGateway(process.env.LOBEHUB_DEVICE_GATEWAY_ENGINE);

/** Keep both the personal dial and workspace shares bound to the captured sign-in. */
export function loopTicketIssuer(
  session: GatewaySession,
  isCurrent: () => boolean,
  tokenParams: () => Parameters<typeof resolveFreshPersonalToken>[0],
): IssueLoopDeviceTicket {
  return async (deviceId, workspaceId) => {
    if (!isCurrent() || !session.userId) throw new Error('The desktop login changed');
    const token = await resolveFreshPersonalToken({
      ...tokenParams(),
      expectedUserId: session.userId,
    });
    if (!token || !isCurrent()) throw new Error('No current login for device ticket');
    const ticket = await requestLoopTicket(
      { serverUrl: session.serverUrl, token, tokenType: 'jwt' },
      { deviceId, kind: 'device' },
      workspaceId,
    );
    if (!isCurrent()) throw new Error('The desktop login changed');
    return ticket;
  };
}

/** What the app serves on the Go gateway, the same for this computer and for its shares. */
export const gatewayCapabilities = (tools: boolean, rpc: boolean) => ({
  loopDirectoryV1: tools,
  loopFileVersionV1: tools && rpc,
  loopSkillV1: tools,
  terminalRpc: rpc,
});
