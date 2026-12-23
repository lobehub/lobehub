import {
  GatewayClient,
  type GatewayClientLogger,
  keepLoopConnection,
  type LoopConnection,
} from '@lobechat/device-gateway-client';

import type { ResolvedAuth } from '../../auth/resolveToken';
import { CLI_USER_AGENT } from '../../constants/clientIdentity';
import type { DaemonStatus } from '../../daemon/manager';
import { resolveDevicePlatform } from '../../device/platform';
import { cliVersion } from '../../pkg';
import { loadOrCreateConnectionId } from '../../settings';
import { bindGatewayClientHandlers, type GatewayHandlerContext } from './handlers';
import { createLoopGatewayOptions } from './resolveGateway';
import { createMainGatewayTokenGetter } from './tokenFreshness';

interface GoGatewayConnection {
  client: GatewayClient;
  link: LoopConnection;
}

/** `status` names this process's own device, never one of its workspace shares. */
export type GoGatewayStatus = NonNullable<DaemonStatus['goGateway']>;

const withPrefix = (logger: GatewayClientLogger): GatewayClientLogger => ({
  debug: (message, ...args) => logger.debug(`[Go gateway] ${message}`, ...args),
  error: (message, ...args) => logger.error(`[Go gateway] ${message}`, ...args),
  info: (message, ...args) => logger.info(`[Go gateway] ${message}`, ...args),
  warn: (message, ...args) => logger.warn(`[Go gateway] ${message}`, ...args),
});

/**
 * The connections `--gateway-engine go-v1` adds: one to the Go gateway for each identity this
 * process also holds on the device gateway, itself and every workspace it is shared into.
 *
 * Each serves the requests its own gateway sends, through the same handlers. What a device does
 * once, such as reporting logins, uploading metrics and settling orphaned runs, stays with the
 * device gateway connection.
 */
export const createGoGateway = ({
  channel,
  enabled,
  getAuth,
  getHandlerContext,
  logger: baseLogger,
  onStatus,
  processWorkspaceId,
  setAuth,
}: {
  channel: string;
  /** Without it there is nothing to manage, and nothing is returned. */
  enabled: boolean;
  getAuth: () => ResolvedAuth;
  getHandlerContext: () => GatewayHandlerContext;
  logger: GatewayClientLogger;
  onStatus: () => void;
  /** Set for `--workspace`: the process itself is a device of this workspace. */
  processWorkspaceId?: string;
  setAuth: (next: ResolvedAuth) => void;
}) => {
  if (!enabled) return;
  const logger = withPrefix(baseLogger);
  const connections = new Map<string | undefined, GoGatewayConnection>();
  let closed = false;

  // Tickets are asked for with the account's own token. The device gateway connection of a
  // workspace device holds a workspace token instead, whose age says nothing about this one.
  const getFreshAccountToken = createMainGatewayTokenGetter({
    getAuth,
    getConnectToken: () => getAuth().token,
    setAuth,
    setConnectToken: () => {},
  });

  const close = (workspaceId?: string) => {
    const connection = connections.get(workspaceId);
    connections.delete(workspaceId);
    connection?.link.close();
  };

  return {
    close,
    closeAll: () => {
      closed = true;
      for (const workspaceId of connections.keys()) close(workspaceId);
    },
    connections: () => connections.values(),
    /** Connects as `deviceId`, in place of the connection that workspace already had. */
    open: ({ deviceId, workspaceId }: { deviceId: string; workspaceId?: string }) => {
      close(workspaceId);
      if (closed) return;
      const { serverUrl, userId } = getAuth();
      const context = getHandlerContext();
      const client = new GatewayClient({
        ...createLoopGatewayOptions({
          externalOnly: context.externalOnly,
          getAuth,
          getFreshAccountToken,
        }),
        channel,
        clientVersion: cliVersion,
        connectionId: loadOrCreateConnectionId(),
        deviceId,
        logger,
        platform: resolveDevicePlatform().platform,
        serverUrl,
        // Every dial brings its own ticket.
        token: '',
        userAgent: CLI_USER_AGENT,
        userId: workspaceId ? undefined : userId,
        workspaceId,
      });
      bindGatewayClientHandlers(client, { ...context, goGateway: true }, workspaceId);
      const link = keepLoopConnection(client, logger.warn);
      const connection = { client, link };
      connections.set(workspaceId, connection);
      client.on('status_changed', () => {
        if (workspaceId === processWorkspaceId && connections.get(workspaceId) === connection)
          onStatus();
      });
      link.start();
    },
    retry: () => {
      for (const { link } of connections.values()) link.retry();
    },
    status: (): GoGatewayStatus => {
      const client = connections.get(processWorkspaceId)?.client;
      const connectionStatus = client?.connectionStatus ?? 'connecting';
      // The address comes with a ticket, so there is none to show before the first one.
      return {
        connectionStatus,
        ...(client && connectionStatus === 'connected' && { gatewayUrl: client.getGatewayUrl() }),
      };
    },
  };
};
