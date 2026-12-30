import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import os from 'node:os';

import type { DeviceMetricSample } from '@lobechat/types';
import { decodeJwt } from 'jose';
import WebSocket from 'ws';

import { toDeviceGatewayWebSocketUrl } from './endpoint';
import { DeviceTunnelHost } from './tunnel';
import type {
  AgentRunAckMessage,
  AgentRunRequestMessage,
  ClientMessage,
  ConnectionStatus,
  DeviceCapabilities,
  ExecSessionOpenMessage,
  GatewayClientEvents,
  MessageApiRequestMessage,
  MessageApiResponseMessage,
  RpcRequestMessage,
  RpcResponseMessage,
  ServerMessage,
  StreamSignalMessage,
  SystemInfoRequestMessage,
  SystemInfoResponseMessage,
  ToolCallCancelMessage,
  ToolCallCompletionAckMessage,
  ToolCallCompletionMessage,
  ToolCallRequestMessage,
  ToolCallResponseMessage,
} from './types';
import { createWebSocketProxyAgent } from './wsProxyAgent';

// ─── Constants ───

const DEFAULT_GATEWAY_URL = 'https://device-gateway.lobehub.com';
const HEARTBEAT_INTERVAL = 30_000; // 30s
const HEARTBEAT_ACK_TIMEOUT_MS = 10_000; // 10s before escalating to rapid confirmation probe
const PROBE_ACK_TIMEOUT_MS = 5_000; // 5s deadline for wake/network/confirmation liveness probes
const NETWORK_MONITOR_INTERVAL_MS = 5_000; // 5s local-only check for OS sleep jumps & IP changes
const SLEEP_JUMP_THRESHOLD_MS = 10_000; // Wall-clock jump beyond interval indicates OS sleep/wake
const INITIAL_RECONNECT_DELAY = 1000; // 1s
const MAX_RECONNECT_DELAY = 30_000; // 30s
const MAX_MISSED_HEARTBEATS = 3; // Safety cap alongside per-heartbeat ACK watchdog
/**
 * Budget for the whole pre-connected window: TCP + TLS + HTTP upgrade AND the
 * `auth_success` reply. Neither phase raises an event of its own when it simply
 * hangs, so without a deadline the client waits on the OS TCP timeout — observed
 * stalling a reconnect for 15+ minutes while the device sat offline.
 */
const CONNECT_TIMEOUT = 15_000; // 15s
const METRICS_ACK_TIMEOUT_MS = 15_000;
const COMPLETION_ACK_TIMEOUT_MS = 30_000;
/**
 * Close reason the gateway sends when a newer socket with the same
 * `connectionId` takes over. `connectionId` is persisted per install, so this
 * is how a second process of the same install (two `lh connect` sharing one
 * home) shows up.
 */
const REPLACED_CLOSE_REASON = 'Replaced by new connection';

// ─── Logger Interface ───

export interface GatewayClientLogger {
  debug: (msg: string, ...args: unknown[]) => void;
  error: (msg: string, ...args: unknown[]) => void;
  info: (msg: string, ...args: unknown[]) => void;
  warn: (msg: string, ...args: unknown[]) => void;
}

const completionAckKey = (operationId: string, toolCallId: string) =>
  `${operationId}:${toolCallId}`;

const noopLogger: GatewayClientLogger = {
  debug: () => {},
  error: () => {},
  info: () => {},
  warn: () => {},
};

const DEFAULT_JWT_EXPIRY_SKEW_MS = 30_000;

/**
 * Parse the JWT `exp` claim in milliseconds without verifying the signature.
 * Returns `undefined` for non-JWT tokens or tokens without a numeric `exp`.
 */
export function parseJwtExpMs(token: string): number | undefined {
  try {
    const { exp } = decodeJwt(token);
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Check whether a JWT token is expired (or within `skewMs` of expiring).
 * Non-JWT tokens (e.g. API keys) return `false`.
 */
export function isJwtExpired(token: string, skewMs = DEFAULT_JWT_EXPIRY_SKEW_MS): boolean {
  const expMs = parseJwtExpMs(token);
  if (expMs === undefined) return false;
  return Date.now() >= expMs - skewMs;
}

/**
 * Deterministic fingerprint of active non-internal network interfaces.
 * Changes when switching Wi-Fi, toggling VPN, plugging Ethernet, or renewing DHCP.
 */
export function networkInterfaceFingerprint(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string {
  const entries: string[] = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (!addr || addr.internal) continue;
      entries.push(`${name}:${addr.family}:${addr.address}`);
    }
  }
  entries.sort();
  return entries.join('|');
}

export interface GatewayClientOptions {
  /** Auto-reconnect on disconnection (default: true) */
  autoReconnect?: boolean;
  /**
   * Freeform routing label for this connection, e.g. `desktop` / `desktop-dev`
   * / `cli` / `cli-dev`. Used by the gateway for dispatch priority + UI; it does
   * NOT participate in stale-connection dedupe (that's `connectionId`).
   */
  channel?: string;
  /** Sent as `x-lobe-client-version` on the WebSocket upgrade, for version gating. */
  clientVersion?: string;
  /**
   * Stable per-install random UUID identifying this connection. The gateway uses
   * it as the stale-connection dedupe key, so multiple channels on the same
   * physical device (same `deviceId`) coexist. Defaults to a fresh UUID, which
   * means a fresh dedupe identity per process — callers that want a reconnect to
   * replace its own previous socket should pass a persisted value.
   */
  connectionId?: string;
  /**
   * How long to wait for a connection to become fully authenticated before
   * abandoning it and retrying (default: 15s).
   */
  connectTimeoutMs?: number;
  deviceId?: string;
  gatewayUrl?: string;
  /**
   * Injectable `os.networkInterfaces` reader for tests. Defaults to `os.networkInterfaces`.
   */
  getNetworkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  /**
   * Optional token provider invoked before every (re)connection attempt so
   * automatic reconnects never replay a stale JWT that expired while the
   * socket was connected or offline.
   */
  getToken?: () => Promise<string | null | undefined> | string | null | undefined;
  /**
   * How long to wait for a periodic heartbeat ACK before sending a rapid
   * confirmation probe (default: 10s).
   */
  heartbeatAckTimeoutMs?: number;
  logger?: GatewayClientLogger;
  /**
   * Interval for the local-only sleep-jump & network-interface monitor (default: 5s).
   * Set to `0` to disable monitoring.
   */
  networkMonitorIntervalMs?: number;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Platform reported in the handshake. Defaults to `process.platform`; pass an
   * explicit value when it is wrong for the device (e.g. `android` on an Android
   * host whose kernel reports `linux`, or `ios` / `android` from a mobile client).
   */
  platform?: string;
  /**
   * How long to wait for a fast liveness probe ACK (after OS wake, network switch,
   * or a missed periodic heartbeat) before forcing reconnect (default: 5s).
   */
  probeAckTimeoutMs?: number;
  /**
   * Dial only with a token `getToken` has just returned. For a gateway that takes one-time
   * tickets, where neither `token` nor an earlier ticket can log in, however long it is valid.
   * Without a fresh token the dial is skipped and tried again like any failed one.
   */
  requireFreshToken?: boolean;
  serverUrl?: string;
  /**
   * Wall-clock jump beyond `networkMonitorIntervalMs` that signals OS sleep/wake
   * (default: 10s).
   */
  sleepJumpThresholdMs?: number;
  token: string;
  tokenType?: 'apiKey' | 'jwt' | 'serviceToken';
  /**
   * Serve HTTP tunnel requests: the gateway relays a browser request to a
   * loopback port on this machine (`http://127.0.0.1:<port>/…`) so a dev server
   * running here can be opened from the cloud UI. Default: enabled. Callers
   * that must never expose local ports can turn it off; the gateway then gets a
   * `TUNNEL_DISABLED` ack instead of silence.
   */
  tunnel?: boolean;
  /**
   * Identify the product build on the WebSocket upgrade (`User-Agent`).
   * Gateway-side version gating reads this or {@link clientVersion}.
   */
  userAgent?: string;
  userId?: string;
  /**
   * When set, the connection enrolls as a WORKSPACE-owned device: the gateway
   * routes it to the `workspace:<id>` principal (reachable by all members)
   * instead of the signer's personal one. The connect token must carry a
   * matching `workspace_id` claim or the gateway rejects the socket.
   */
  workspaceId?: string;
}

export class GatewayClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private tunnelHost: DeviceTunnelHost | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatAckTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatProbePhase: 'idle' | 'periodic' | 'probe' = 'idle';
  private networkMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private lastMonitorTickAt = 0;
  private lastNetworkFingerprint: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = INITIAL_RECONNECT_DELAY;
  private missedHeartbeats = 0;
  private status: ConnectionStatus = 'disconnected';
  private pendingMetricAcks = new Map<
    string,
    { reject: (error: Error) => void; resolve: () => void }
  >();
  private pendingCompletionAcks = new Map<
    string,
    {
      reject: (error: Error) => void;
      resolve: (ack: Omit<ToolCallCompletionAckMessage, 'type'>) => void;
    }
  >();
  private intentionalDisconnect = false;
  private connectAttemptId = 0;
  /**
   * When each socket abandoned mid-handshake was abandoned. Only such a socket
   * can reach the gateway after its successor and knock it off with the
   * takeover reason: an opened socket was registered before the successor
   * existed. Each can do that at most once, and only within `connectTimeoutMs`
   * (the handshake budget), so a takeover consumes one live entry and anything
   * beyond them is another client.
   */
  private inFlightAbandons: number[] = [];
  private capabilities?: DeviceCapabilities;
  private deviceId: string;
  private connectionId: string;
  private channel?: string;
  getGatewayUrl(): string {
    return this.gatewayUrl;
  }

  private gatewayUrl: string;
  private getToken?: GatewayClientOptions['getToken'];
  private requireFreshToken: boolean;
  private platform: string;
  private token: string;
  private tokenType?: 'apiKey' | 'jwt' | 'serviceToken';
  private clientVersion?: string;
  private userAgent?: string;
  private userId?: string;
  private workspaceId?: string;
  private serverUrl?: string;
  private logger: GatewayClientLogger;
  private autoReconnect: boolean;
  private connectTimeoutMs: number;
  private heartbeatAckTimeoutMs: number;
  private probeAckTimeoutMs: number;
  private networkMonitorIntervalMs: number;
  private sleepJumpThresholdMs: number;
  private getNetworkInterfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  private now: () => number;

  constructor(options: GatewayClientOptions) {
    super();
    this.token = options.token;
    this.tokenType = options.tokenType;
    this.clientVersion = options.clientVersion;
    this.userAgent = options.userAgent;
    this.gatewayUrl = options.gatewayUrl || DEFAULT_GATEWAY_URL;
    this.getToken = options.getToken;
    this.requireFreshToken = options.requireFreshToken ?? false;
    this.deviceId = options.deviceId || randomUUID();
    this.connectionId = options.connectionId || randomUUID();
    this.channel = options.channel;
    this.platform = options.platform || process.platform;
    this.serverUrl = options.serverUrl;
    this.userId = options.userId;
    this.workspaceId = options.workspaceId;
    this.logger = options.logger || noopLogger;
    this.autoReconnect = options.autoReconnect ?? true;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT;
    this.heartbeatAckTimeoutMs = options.heartbeatAckTimeoutMs ?? HEARTBEAT_ACK_TIMEOUT_MS;
    this.probeAckTimeoutMs = options.probeAckTimeoutMs ?? PROBE_ACK_TIMEOUT_MS;
    this.networkMonitorIntervalMs = options.networkMonitorIntervalMs ?? NETWORK_MONITOR_INTERVAL_MS;
    this.sleepJumpThresholdMs = options.sleepJumpThresholdMs ?? SLEEP_JUMP_THRESHOLD_MS;
    this.getNetworkInterfaces = options.getNetworkInterfaces ?? os.networkInterfaces;
    this.now = options.now ?? Date.now;
    if (options.tunnel !== false) {
      this.tunnelHost = new DeviceTunnelHost({
        backlog: () => this.ws?.bufferedAmount ?? 0,
        logger: this.logger,
        send: (frame) => this.sendMessage(frame),
      });
    }
  }

  // ─── Public API ───

  get connectionStatus(): ConnectionStatus {
    return this.status;
  }

  get currentDeviceId(): string {
    return this.deviceId;
  }

  /** Tunnel HTTP requests and WebSockets this device is serving right now. */
  get activeTunnelCount(): number {
    return this.tunnelHost?.activeCount ?? 0;
  }

  get currentConnectionId(): string {
    return this.connectionId;
  }

  /**
   * The sign-in this client connects with, for a sibling connection of the same device (the
   * desktop's stream host). `token_changed` reports each new token.
   */
  get credentials(): { gatewayUrl: string; serverUrl?: string; token: string; userId?: string } {
    return {
      gatewayUrl: this.gatewayUrl,
      serverUrl: this.serverUrl,
      token: this.token,
      userId: this.userId,
    };
  }

  override on<K extends keyof GatewayClientEvents>(
    event: K,
    listener: GatewayClientEvents[K],
  ): this {
    return super.on(event, listener);
  }

  override emit<K extends keyof GatewayClientEvents>(
    event: K,
    ...args: Parameters<GatewayClientEvents[K]>
  ): boolean {
    return super.emit(event, ...args);
  }

  /**
   * Update the auth token used for (re)connections.
   * Call this after refreshing an expired JWT, then call `reconnect()`.
   */
  updateToken(token: string): void {
    this.setToken(token);
  }

  private setToken(token: string) {
    if (token === this.token) return;
    this.token = token;
    this.emit('token_changed', token);
  }

  /**
   * Immediately verify the active socket (or wake up a backoff reconnect) after
   * an OS sleep/wake or network-interface transition.
   *
   * - While sitting in exponential backoff (`reconnecting`), cancels the wait
   *   and dials immediately with a reset backoff.
   * - While `connected`, sends an immediate heartbeat with a short ACK deadline
   *   (`probeAckTimeoutMs`, default 5s); healthy sockets stay untouched while
   *   half-open sockets reconnect within seconds instead of waiting 65–120s.
   */
  probeOrReconnect(reason = 'connectivity change'): void {
    if (this.intentionalDisconnect) return;

    if (this.status === 'reconnecting' && this.reconnectTimer) {
      this.logger.info(`Waking reconnect backoff immediately (${reason})`);
      this.clearReconnectTimer();
      this.reconnectDelay = INITIAL_RECONNECT_DELAY;
      void this.doConnect();
      return;
    }

    if (this.status !== 'connected' || this.ws?.readyState !== WebSocket.OPEN) return;
    if (this.heartbeatProbePhase === 'probe') return;

    this.logger.info(`Probing gateway connection (${reason})`);
    this.sendHeartbeatProbe(reason);
  }

  /**
   * Force a reconnect cycle: close the current WebSocket and establish a new connection.
   * Useful after calling `updateToken()` with a fresh JWT.
   */
  async reconnect(): Promise<void> {
    this.cleanup();
    this.intentionalDisconnect = false;
    this.reconnectDelay = INITIAL_RECONNECT_DELAY;
    this.startNetworkMonitor();
    await this.doConnect();
  }

  async connect(): Promise<void> {
    if (this.status === 'connected' || this.status === 'connecting') {
      return;
    }
    this.intentionalDisconnect = false;
    this.startNetworkMonitor();
    await this.doConnect();
  }

  async disconnect(): Promise<void> {
    // Explicit log so a permanent stop (e.g. the auth_failed path calls
    // disconnect()) is provable from logs instead of inferred from the
    // absence of later reconnect lines.
    this.logger.info('Intentional disconnect; auto-reconnect disabled');
    this.intentionalDisconnect = true;
    this.connectAttemptId += 1;
    this.stopNetworkMonitor();
    this.cleanup();
    this.setStatus('disconnected');
  }

  sendToolCallResponse(response: Omit<ToolCallResponseMessage, 'type'>): void {
    this.sendMessage({
      ...response,
      type: 'tool_call_response',
    });
  }

  sendMessageApiResponse(response: Omit<MessageApiResponseMessage, 'type'>): void {
    this.sendMessage({
      ...response,
      type: 'message_api_response',
    });
  }

  /**
   * Push a batch of health samples to the gateway (its only store) and resolve
   * once the gateway acks it. Rejects when not connected, when the connection
   * drops mid-flight, or when no ack arrives in time — the caller keeps the
   * batch and retries later.
   */
  reportMetrics(samples: DeviceMetricSample[]): Promise<void> {
    if (this.status !== 'connected' || this.ws?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Gateway not connected'));
    }
    const batchId = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingMetricAcks.delete(batchId);
        reject(new Error('Timed out waiting for device_metrics_ack'));
      }, METRICS_ACK_TIMEOUT_MS);
      this.pendingMetricAcks.set(batchId, {
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
      this.sendMessage({ batchId, samples, type: 'device_metrics' });
    });
  }

  /**
   * Send the late result of a call the device kept watching, and resolve with
   * the gateway's verdict. Rejects when not connected, when the connection drops
   * mid-flight, or when no ack arrives in time — the caller keeps the result and
   * sends it again, which is safe because the server applies it at most once.
   */
  reportToolCallCompletion(
    completion: Omit<ToolCallCompletionMessage, 'type'>,
  ): Promise<Omit<ToolCallCompletionAckMessage, 'type'>> {
    if (this.status !== 'connected' || this.ws?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Gateway not connected'));
    }
    const key = completionAckKey(completion.operationId, completion.toolCallId);
    // A resend supersedes the attempt still waiting on this socket.
    this.pendingCompletionAcks.get(key)?.reject(new Error('Superseded by a newer send'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCompletionAcks.delete(key);
        reject(new Error('Timed out waiting for tool_call_completion_ack'));
      }, COMPLETION_ACK_TIMEOUT_MS);
      this.pendingCompletionAcks.set(key, {
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        resolve: (ack) => {
          clearTimeout(timer);
          resolve(ack);
        },
      });
      this.sendMessage({ ...completion, type: 'tool_call_completion' });
    });
  }

  /**
   * Capabilities declared in every later auth message. They can change while the app runs (Xcode
   * installed, permissions granted), so they are set rather than fixed at construction; a change
   * reaches the gateway on the next (re)connect. Each part of the app declares its own; the ones
   * it leaves out stay as they are.
   */
  setCapabilities(capabilities: DeviceCapabilities): void {
    this.capabilities = { ...this.capabilities, ...capabilities };
  }

  /** Signals another device of this account for a streaming session; dropped while disconnected. */
  sendStreamSignal(signal: Omit<StreamSignalMessage, 'type'>): void {
    this.sendMessage({ ...signal, type: 'stream_signal' });
  }

  sendSystemInfoResponse(response: Omit<SystemInfoResponseMessage, 'type'>): void {
    this.sendMessage({
      ...response,
      type: 'system_info_response',
    });
  }

  sendRpcResponse(response: Omit<RpcResponseMessage, 'type'>): void {
    this.sendMessage({
      ...response,
      type: 'rpc_response',
    });
  }

  sendAgentRunAck(response: Omit<AgentRunAckMessage, 'type'>): void {
    this.sendMessage({
      ...response,
      type: 'agent_run_ack',
    });
  }

  // ─── Connection Logic ───

  private async doConnect(): Promise<void> {
    this.clearReconnectTimer();
    const attemptId = ++this.connectAttemptId;

    this.setStatus('connecting');

    if (this.getToken) {
      let freshToken: string | null | undefined;
      let failure: Error | undefined;
      let tokenTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        freshToken = await Promise.race([
          Promise.resolve(this.getToken()),
          new Promise<never>((_, reject) => {
            tokenTimer = setTimeout(
              () => reject(new Error(`Token acquisition timeout after ${this.connectTimeoutMs}ms`)),
              this.connectTimeoutMs,
            );
          }),
        ]);
      } catch (error) {
        if (attemptId !== this.connectAttemptId || this.intentionalDisconnect) return;
        failure = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(`Failed to fetch auth token before connecting: ${failure.message}`);
      } finally {
        if (tokenTimer) clearTimeout(tokenTimer);
      }

      if (attemptId !== this.connectAttemptId || this.intentionalDisconnect) return;

      if (freshToken) {
        this.setToken(freshToken);
      } else if (this.requireFreshToken || !this.token || isJwtExpired(this.token)) {
        this.logger.warn(
          this.requireFreshToken
            ? 'Skipping WebSocket connect: getToken did not return a fresh token'
            : 'Skipping WebSocket connect: auth token is missing or expired and getToken did not return a fresh token',
        );
        if (this.autoReconnect) {
          this.setStatus('reconnecting');
          this.scheduleReconnect();
        } else {
          this.setStatus('disconnected');
          // Nothing will try again, so this is the only word on why there is no connection.
          if (this.requireFreshToken && failure && this.listenerCount('error') > 0) {
            this.emit('error', failure);
          }
          this.emit('disconnected');
        }
        return;
      }
    }

    try {
      const wsUrl = this.buildWsUrl();
      this.logger.debug(`Connecting to: ${wsUrl}`);

      // `handshakeTimeout` bounds TCP+TLS+upgrade inside `ws` itself, which turns
      // a black-holed handshake into a normal error/close pair. The watchdog
      // below is the belt to that suspenders: it also covers the phase `ws`
      // knows nothing about — an opened socket whose `auth_success` never lands.
      const proxyAgent = createWebSocketProxyAgent(wsUrl);
      const headers: Record<string, string> = {
        ...(this.userAgent ? { 'User-Agent': this.userAgent } : {}),
        ...(this.clientVersion ? { 'x-lobe-client-version': this.clientVersion } : {}),
      };
      const wsOptions = {
        handshakeTimeout: this.connectTimeoutMs,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(proxyAgent ? { agent: proxyAgent } : {}),
      };
      const ws = new WebSocket(wsUrl, wsOptions);

      ws.on('open', this.handleOpen);
      ws.on('message', this.handleMessage);
      ws.on('close', this.handleClose);
      ws.on('error', this.handleError);

      this.ws = ws;
      this.startConnectWatchdog();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to create WebSocket:', msg);
      this.setStatus('disconnected');
      if (this.autoReconnect) {
        this.scheduleReconnect();
      } else {
        this.emit('disconnected');
      }
    }
  }

  private buildWsUrl(): string {
    // Keeps a path prefix (`https://host/gw` → `wss://host/gw/ws`) and tolerates
    // a trailing slash in a hand-entered address.
    const url = toDeviceGatewayWebSocketUrl(this.gatewayUrl);
    const params = new URLSearchParams({
      connectionId: this.connectionId,
      deviceId: this.deviceId,
      hostname: os.hostname(),
      platform: this.platform,
    });

    if (this.channel) {
      params.set('channel', this.channel);
    }

    if (this.clientVersion) {
      params.set('clientVersion', this.clientVersion);
    }

    // Workspace device: route to the `workspace:<id>` principal. Otherwise the
    // personal path passes userId. (The DO re-validates the token's claim, so
    // the routing param alone grants nothing.)
    if (this.workspaceId) {
      params.set('workspaceId', this.workspaceId);
    } else if (this.userId) {
      params.set('userId', this.userId);
    }

    url.search = params.toString();
    return url.toString();
  }

  /**
   * Best-effort JWT `exp` readout for auth logs. Internal backoff/heartbeat
   * reconnects reuse `this.token`, so whether the token was already expired
   * at auth time is the deciding fact when diagnosing auth failures from
   * logs. Never logs the token itself.
   */
  private describeTokenExpiry(): string {
    const expMs = parseJwtExpMs(this.token);
    if (expMs === undefined) return 'token exp: none';
    const expired = Date.now() >= expMs;
    return `token exp: ${new Date(expMs).toISOString()}${expired ? ' (EXPIRED)' : ''}`;
  }

  // ─── WebSocket Event Handlers ───

  private handleOpen = () => {
    this.logger.info(`WebSocket connected, sending auth... (${this.describeTokenExpiry()})`);
    this.reconnectDelay = INITIAL_RECONNECT_DELAY;
    this.setStatus('authenticating');

    // Send token as first message instead of in URL
    this.sendMessage({
      capabilities: this.capabilities,
      ...(this.clientVersion ? { clientVersion: this.clientVersion } : {}),
      serverUrl: this.serverUrl,
      token: this.token,
      tokenType: this.tokenType,
      type: 'auth',
    });
  };

  private handleMessage = (data: WebSocket.Data) => {
    try {
      const message = JSON.parse(String(data)) as ServerMessage;

      switch (message.type) {
        case 'auth_success': {
          this.logger.info('Authentication successful');
          this.clearConnectWatchdog();
          this.setStatus('connected');
          this.startHeartbeat();
          this.emit('connected');
          break;
        }

        case 'auth_failed': {
          const reason = (message as any).reason || 'Unknown reason';
          this.logger.error(`Authentication failed: ${reason}`);
          this.emit('auth_failed', reason);
          this.disconnect();
          break;
        }

        case 'heartbeat_ack': {
          this.missedHeartbeats = 0;
          this.clearHeartbeatAckTimer();
          this.emit('heartbeat_ack');
          break;
        }

        case 'tool_call_request': {
          this.emit('tool_call_request', message as ToolCallRequestMessage);
          break;
        }

        case 'tool_call_cancel': {
          this.emit('tool_call_cancel', message as ToolCallCancelMessage);
          break;
        }

        case 'message_api_request': {
          this.emit('message_api_request', message as MessageApiRequestMessage);
          break;
        }

        case 'system_info_request': {
          this.emit('system_info_request', message as SystemInfoRequestMessage);
          break;
        }

        case 'rpc_request': {
          this.emit('rpc_request', message as RpcRequestMessage);
          break;
        }

        case 'agent_run_request': {
          this.emit('agent_run_request', message as AgentRunRequestMessage);
          break;
        }

        case 'exec_session_open': {
          this.emit('exec_session_open', message as ExecSessionOpenMessage);
          break;
        }

        case 'auth_expired': {
          this.logger.warn('Received auth_expired from gateway');
          this.emit('auth_expired');
          break;
        }

        case 'tool_call_completion_ack': {
          const { type: _type, ...ack } = message as ToolCallCompletionAckMessage;
          const key = completionAckKey(ack.operationId, ack.toolCallId);
          const pending = this.pendingCompletionAcks.get(key);
          this.pendingCompletionAcks.delete(key);
          pending?.resolve(ack);
          break;
        }

        case 'device_metrics_ack': {
          const pending = this.pendingMetricAcks.get(message.batchId);
          this.pendingMetricAcks.delete(message.batchId);
          pending?.resolve();
          break;
        }

        case 'stream_signal': {
          this.emit('stream_signal', message);
          break;
        }

        case 'tunnel_open':
        case 'tunnel_data':
        case 'tunnel_ack':
        case 'tunnel_close':
        case 'tunnel_ws_open':
        case 'tunnel_ws_message':
        case 'tunnel_ws_close': {
          if (this.tunnelHost) this.tunnelHost.handleFrame(message);
          else if (message.type === 'tunnel_open' || message.type === 'tunnel_ws_open')
            this.sendMessage({
              connId: message.connId,
              error: 'TUNNEL_DISABLED',
              ok: false,
              type: message.type === 'tunnel_open' ? 'tunnel_open_ack' : 'tunnel_ws_open_ack',
            });
          break;
        }

        default: {
          this.logger.warn('Unknown message type:', (message as any).type);
        }
      }
    } catch (error) {
      this.logger.error('Failed to parse WebSocket message:', error as string);
    }
  };

  private handleClose = (code: number, reason: Buffer) => {
    this.logger.info(`WebSocket closed: code=${code} reason=${reason.toString()}`);
    this.stopHeartbeat();
    // In-flight tunnels can't survive the socket: their frames have nowhere to
    // go and the browser side is already being failed by the gateway.
    this.tunnelHost?.closeAll('DEVICE_DISCONNECTED');
    this.rejectPendingMetricAcks();
    // `handshakeTimeout` closes the socket on its own, so the watchdog must be
    // disarmed here or it would fire later and force a SECOND reconnect on top
    // of the one this close already scheduled.
    this.clearConnectWatchdog();
    this.ws = null;

    if (
      !this.intentionalDisconnect &&
      reason.toString() === REPLACED_CLOSE_REASON &&
      !this.consumeInFlightAbandon()
    ) {
      // Another client holding our connectionId just took over. Reconnecting
      // would knock it off in turn: the two would trade the connection every
      // second, and each tool call would land on whichever connected last —
      // including a getCommandOutput sent to the process that never ran the
      // command. Newest wins; this one stays down.
      this.logger.warn(
        'Connection taken over by another client with the same connection id; not reconnecting',
      );
      this.stopNetworkMonitor();
      this.setStatus('disconnected');
      this.emit('replaced');
      this.emit('disconnected');
      return;
    }

    if (!this.intentionalDisconnect && this.autoReconnect) {
      this.setStatus('reconnecting');
      this.scheduleReconnect();
    } else {
      this.stopNetworkMonitor();
      this.setStatus('disconnected');
      this.emit('disconnected');
    }
  };

  /** Attribute a takeover to one of our own late sockets, if one can still land. */
  private consumeInFlightAbandon(): boolean {
    const now = Date.now();
    this.inFlightAbandons = this.inFlightAbandons.filter((at) => now - at <= this.connectTimeoutMs);
    return this.inFlightAbandons.shift() !== undefined;
  }

  private handleError = (error: Error) => {
    this.logger.error('WebSocket error:', error.message);
    this.emit('error', error);
  };

  // ─── Heartbeat ───

  private startHeartbeat() {
    this.stopHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      if (this.heartbeatProbePhase !== 'idle') return;
      this.missedHeartbeats++;
      if (this.missedHeartbeats > MAX_MISSED_HEARTBEATS) {
        this.forceReconnect(`Missed ${this.missedHeartbeats} heartbeat acks, forcing reconnect`);
        return;
      }
      this.heartbeatProbePhase = 'periodic';
      this.sendMessage({ type: 'heartbeat' });
      this.heartbeatAckTimer = setTimeout(() => {
        this.heartbeatAckTimer = null;
        if (this.status !== 'connected') {
          this.heartbeatProbePhase = 'idle';
          return;
        }
        this.logger.warn(
          `No heartbeat_ack within ${this.heartbeatAckTimeoutMs}ms; sending confirmation probe`,
        );
        this.sendHeartbeatProbe('missed periodic heartbeat');
      }, this.heartbeatAckTimeoutMs);
    }, HEARTBEAT_INTERVAL);
  }

  private sendHeartbeatProbe(reason: string) {
    this.clearHeartbeatAckTimer();
    this.heartbeatProbePhase = 'probe';
    this.sendMessage({ type: 'heartbeat' });
    this.heartbeatAckTimer = setTimeout(() => {
      this.heartbeatAckTimer = null;
      this.heartbeatProbePhase = 'idle';
      if (this.status !== 'connected') return;
      this.reconnectDelay = INITIAL_RECONNECT_DELAY;
      this.forceReconnect(
        `Heartbeat probe timed out after ${this.probeAckTimeoutMs}ms (${reason}), forcing reconnect`,
      );
    }, this.probeAckTimeoutMs);
  }

  private clearHeartbeatAckTimer() {
    if (this.heartbeatAckTimer) {
      clearTimeout(this.heartbeatAckTimer);
      this.heartbeatAckTimer = null;
    }
    this.heartbeatProbePhase = 'idle';
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearHeartbeatAckTimer();
  }

  // ─── Sleep / Network-Change Monitor ───

  private readNetworkFingerprint(): string | null {
    try {
      return networkInterfaceFingerprint(this.getNetworkInterfaces());
    } catch {
      return null;
    }
  }

  private startNetworkMonitor() {
    if (this.networkMonitorIntervalMs <= 0 || this.networkMonitorTimer) return;
    this.lastMonitorTickAt = this.now();
    this.lastNetworkFingerprint = this.readNetworkFingerprint();
    this.networkMonitorTimer = setInterval(() => {
      const now = this.now();
      const elapsed = now - this.lastMonitorTickAt;
      this.lastMonitorTickAt = now;

      const nextFingerprint = this.readNetworkFingerprint();
      const networkChanged =
        this.lastNetworkFingerprint !== null &&
        nextFingerprint !== null &&
        nextFingerprint !== this.lastNetworkFingerprint;
      if (nextFingerprint !== null) {
        this.lastNetworkFingerprint = nextFingerprint;
      }

      const sleepDetected = elapsed > this.networkMonitorIntervalMs + this.sleepJumpThresholdMs;
      if (sleepDetected) {
        this.probeOrReconnect(`system wake detected after ${Math.round(elapsed / 1000)}s gap`);
      } else if (networkChanged) {
        this.probeOrReconnect('network interface changed');
      }
    }, this.networkMonitorIntervalMs);
  }

  private stopNetworkMonitor() {
    if (this.networkMonitorTimer) {
      clearInterval(this.networkMonitorTimer);
      this.networkMonitorTimer = null;
    }
    this.lastMonitorTickAt = 0;
    this.lastNetworkFingerprint = null;
  }

  // ─── Connect watchdog ───

  private startConnectWatchdog() {
    this.clearConnectWatchdog();
    this.connectWatchdogTimer = setTimeout(() => {
      this.connectWatchdogTimer = null;
      this.forceReconnect(
        `No authenticated connection within ${this.connectTimeoutMs}ms (status: ${this.status}), forcing reconnect`,
      );
    }, this.connectTimeoutMs);
  }

  private clearConnectWatchdog() {
    if (this.connectWatchdogTimer) {
      clearTimeout(this.connectWatchdogTimer);
      this.connectWatchdogTimer = null;
    }
  }

  /**
   * Abandon the current socket and drive the retry ourselves. `closeWebSocket`
   * detaches our listeners, so `handleClose` will NOT run — every forced path
   * has to schedule the next attempt itself or the client goes quiet for good.
   */
  private forceReconnect(reason: string) {
    this.logger.warn(reason);
    this.closeWebSocket();
    this.stopHeartbeat();
    this.clearConnectWatchdog();

    if (this.autoReconnect) {
      this.setStatus('reconnecting');
      this.scheduleReconnect();
    } else {
      this.setStatus('disconnected');
      this.emit('disconnected');
    }
  }

  // ─── Reconnection (exponential backoff) ───

  private scheduleReconnect() {
    this.clearReconnectTimer();

    const delay = this.reconnectDelay;
    this.logger.info(`Scheduling reconnect in ${delay}ms`);
    this.emit('reconnecting', delay);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.logger.info('Attempting reconnect');
      void this.doConnect();
    }, delay);

    // Exponential backoff: 1s → 2s → 4s → 8s → ... → 30s
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // ─── Status ───

  private setStatus(status: ConnectionStatus) {
    if (this.status === status) return;

    this.status = status;
    this.emit('status_changed', status);
  }

  // ─── Helpers ───

  private sendMessage(data: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  /** An ack can no longer arrive on this socket; fail the batches so the sampler retries. */
  private rejectPendingMetricAcks() {
    for (const pending of this.pendingMetricAcks.values()) {
      pending.reject(new Error('Gateway connection closed'));
    }
    this.pendingMetricAcks.clear();
    for (const pending of this.pendingCompletionAcks.values()) {
      pending.reject(new Error('Gateway connection closed'));
    }
    this.pendingCompletionAcks.clear();
  }

  private closeWebSocket() {
    // Every teardown funnels through here — including `forceReconnect`, which
    // detaches `handleClose` — so tunnels must be released here or a forced
    // reconnect would leave loopback fetches running and slots consumed.
    this.tunnelHost?.closeAll('DEVICE_DISCONNECTED');
    this.rejectPendingMetricAcks();
    if (!this.ws) {
      return;
    }
    const ws = this.ws;
    if (ws.readyState === WebSocket.CONNECTING) this.inFlightAbandons.push(Date.now());
    const suppressCloseError = (error: Error) => {
      this.logger.debug(`Ignoring WebSocket error during close: ${error.message}`);
    };
    const cleanupCloseErrorSuppression = () => {
      ws.off('close', cleanupCloseErrorSuppression);
      ws.off('error', suppressCloseError);
    };

    // Remove only listeners registered by this client.
    // Keep a temporary error handler while closing to avoid unhandled
    // "WebSocket was closed before the connection was established" errors.
    ws.off('open', this.handleOpen);
    ws.off('message', this.handleMessage);
    ws.off('close', this.handleClose);
    ws.off('error', this.handleError);
    ws.on('error', suppressCloseError);
    ws.once('close', cleanupCloseErrorSuppression);

    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'Client disconnect');
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to close WebSocket gracefully: ${errorMsg}`);
    }

    this.ws = null;
  }

  private cleanup() {
    this.connectAttemptId += 1;
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.clearConnectWatchdog();
    this.closeWebSocket();
  }
}
