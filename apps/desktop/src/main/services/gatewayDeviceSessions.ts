import type { GatewayClient } from '@lobechat/device-gateway-client';

import { type ExecSessionServerAuth, serveExecSessionsOf } from './gatewayExecSession';

let streamingServer: ((client: GatewayClient) => void) | undefined;

/**
 * Set by StreamingCtr, which owns the Electron-side stream host; kept out of this module's imports
 * so the gateway service does not load Electron's utility process machinery.
 */
export const setStreamingServer = (server: ((client: GatewayClient) => void) | undefined) => {
  streamingServer = server;
};

/**
 * Serves the sessions a gateway connection can open on this device: exec sessions on every
 * connection, device streaming on the personal one only (Device Gateway relays streaming between
 * devices of one personal account).
 */
export const serveDeviceSessionsOf = (
  client: GatewayClient,
  scope?: { workspaceId: string },
  getServerAuth?: () => Promise<ExecSessionServerAuth | undefined>,
) => {
  serveExecSessionsOf(client, getServerAuth);
  if (!scope) streamingServer?.(client);
};
