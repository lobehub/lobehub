import type * as DeviceGateway from '@lobechat/device-gateway-client';
import type { GatewayClient, LoopConnection } from '@lobechat/device-gateway-client';

import { isDev } from '@/const/env';
import { createLogger } from '@/utils/logger';
import { getDesktopUserAgent } from '@/utils/user-agent';

import { serveExecSessionsOf } from './gatewayExecSession';
import {
  gatewayCapabilities,
  type GatewaySession,
  isDesktopLoopGateway,
  loopTicketIssuer,
} from './gatewaySession';

const logger = createLogger('services:gatewayLoopLinks');

/** The device a connection stands for: this computer, or its share into a workspace. */
interface LinkIdentity {
  deviceId: string;
  workspaceId?: string;
}

interface Link extends LinkIdentity {
  client: GatewayClient;
  connection: LoopConnection;
  session: GatewaySession;
}

interface GatewayLoopLinksOptions {
  /** Routes the requests of one connection to the handlers every connection shares. */
  bindRequests: (client: GatewayClient, identity: LinkIdentity) => void;
  getConnectionId: () => string;
  isCurrentSession: (session: GatewaySession) => boolean;
  /** What this app can serve, asked when a connection is opened. */
  serves: () => { rpc: boolean; tools: boolean };
  tokenParams: Parameters<typeof loopTicketIssuer>[2];
}

/**
 * The connections `LOBEHUB_DEVICE_GATEWAY_ENGINE=go-v1` adds: one to the Go gateway for each
 * identity the app also holds on the device gateway.
 *
 * They only answer requests. The status the app shows and what a device does once per connect
 * stay with the device gateway connection, and nothing that happens here reaches it.
 */
export class GatewayLoopLinks {
  private links = new Map<string | undefined, Link>();

  constructor(private readonly options: GatewayLoopLinksOptions) {}

  /**
   * Connects as `identity`, unless this sign-in already does; it redials by itself.
   *
   * Synchronous, with the module the caller has loaded on demand: a share revoked right after it
   * was opened must find the connection to close.
   */
  ensure(
    { GatewayClient, keepLoopConnection }: typeof DeviceGateway,
    session: GatewaySession,
    identity: LinkIdentity,
  ) {
    // Tickets are issued to an account.
    if (!isDesktopLoopGateway() || !session.userId) return;
    const { bindRequests, getConnectionId, isCurrentSession, serves, tokenParams } = this.options;
    const { deviceId, workspaceId } = identity;
    const existing = this.links.get(workspaceId);
    if (existing?.deviceId === deviceId && isCurrentSession(existing.session)) return;
    this.close(workspaceId);

    const { rpc, tools } = serves();
    const client = new GatewayClient({
      ...gatewayCapabilities(tools, rpc),
      channel: isDev ? 'desktop-dev' : 'desktop',
      connectionId: getConnectionId(),
      deviceId,
      issueLoopTicket: loopTicketIssuer(session, () => isCurrentSession(session), tokenParams),
      logger,
      serverUrl: session.serverUrl,
      // Every dial brings its own ticket.
      token: '',
      userAgent: getDesktopUserAgent(),
      userId: workspaceId ? undefined : session.userId,
      workspaceId,
    });
    const name = workspaceId ? `workspace ${workspaceId}` : 'this device';
    client.on('status_changed', (status) => logger.info(`Go gateway, ${name}: ${status}`));
    bindRequests(client, identity);
    serveExecSessionsOf(client);
    const connection = keepLoopConnection(client, (message) => logger.warn(`${message} (${name})`));
    this.links.set(workspaceId, { client, connection, deviceId, session, workspaceId });
    connection.start();
  }

  close(workspaceId?: string) {
    const link = this.links.get(workspaceId);
    this.links.delete(workspaceId);
    link?.connection.close();
  }

  closeAll() {
    for (const workspaceId of this.links.keys()) this.close(workspaceId);
  }

  /** Reads the live connection of the identity `client` stands for, when it is one of these. */
  readerFor(client: GatewayClient): (() => GatewayClient | null) | undefined {
    for (const [workspaceId, link] of this.links)
      if (link.client === client) return () => this.links.get(workspaceId)?.client ?? null;
  }
}
