import { MirroredTerminalEchoGuard } from '../mirroredTerminalEcho';
import { isSessionTerminalEvent } from '../terminalEvent';
import type {
  AgentStreamEvent,
  AgentStreamSessionCompletion,
  ConnectionStatus,
  SessionStatus,
  TerminalSessionStatus,
} from '../types';
import type {
  DocumentChannel,
  DocumentChannelHandler,
  GatewayMuxClientEvents,
  GatewayMuxClientOptions,
  GatewayMuxStatus,
  MuxClientMessage,
  MuxDocServerMessage,
  MuxOperationMessage,
  MuxServerMessage,
  MuxToolResultMessage,
  OperationSubscribeOptions,
  OperationSubscription,
  OperationSubscriptionEvents,
  ToolResultPayload,
} from './types';

// ─── Constants ───

const DEFAULT_HEARTBEAT_INTERVAL = 30_000; // 30s
const INITIAL_RECONNECT_DELAY = 1000; // 1s
const MAX_RECONNECT_DELAY = 30_000; // 30s
const MAX_MISSED_HEARTBEATS = 3;
const MAX_CONSECUTIVE_AUTH_FAILURES = 3;
const MAX_CONSECUTIVE_DIAL_FAILURES = 3;
const TOOL_RESULT_TTL = 120_000; // 120s
const AUTH_CLOSE_CODE = 4401;
/** Must match the hub's WebSocketRequestResponsePair byte-for-byte. */
const HEARTBEAT_WIRE = '{"type":"heartbeat"}';

const TERMINAL_STATUSES = new Set<SessionStatus>(['completed', 'error', 'interrupted']);

const isTerminalStatus = (status?: SessionStatus): status is TerminalSessionStatus =>
  !!status && TERMINAL_STATUSES.has(status);

const randomClientId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// ─── Listener map (browser-compatible, no node:events) ───

type Listener = (...args: any[]) => void;

class ListenerMap {
  private listeners = new Map<string, Set<Listener>>();

  constructor(private readonly tag: string) {}

  on(event: string, listener: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  has(event: string): boolean {
    return (this.listeners.get(event)?.size ?? 0) > 0;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(...args);
      } catch (error) {
        console.error(`[${this.tag}] Error in ${event} listener:`, error);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

// ─── Operation subscription ───

/**
 * One operation's view over the shared socket. Owns the per-op sequence
 * cursor (dedup + resubscribe cursor) and the v1-compatible terminal
 * semantics: a terminal signal emits `session_complete`, then the
 * subscription ends itself and emits `disconnected`.
 */
class OperationSubscriptionImpl implements OperationSubscription {
  readonly operationId: string;
  readonly executor: boolean;
  private _active = true;
  private _status: ConnectionStatus = 'connecting';
  private _lastEventId: string;
  private lastSeq: number;
  private readonly listeners: ListenerMap;
  private readonly terminalEchoGuard: MirroredTerminalEchoGuard;

  constructor(
    private readonly mux: GatewayMuxClient,
    operationId: string,
    options: OperationSubscribeOptions,
  ) {
    this.operationId = operationId;
    this.executor = options.executor ?? false;
    this._lastEventId = options.lastEventId ?? '';
    this.lastSeq = Number(this._lastEventId) || 0;
    this.listeners = new ListenerMap(`GatewayMuxClient:${operationId}`);
    this.terminalEchoGuard = new MirroredTerminalEchoGuard(operationId, 'v2');
  }

  get active(): boolean {
    return this._active;
  }

  get lastEventId(): string {
    return this._lastEventId;
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  on<K extends keyof OperationSubscriptionEvents>(
    event: K,
    listener: OperationSubscriptionEvents[K],
  ): () => void {
    return this.listeners.on(event, listener as Listener);
  }

  sendToolResult(result: ToolResultPayload): boolean {
    if (!this._active) return false;
    return this.mux.sendForSubscription(this, {
      ...result,
      operationId: this.operationId,
      type: 'tool_result',
    });
  }

  sendToolConfirmation(toolCallId: string, approved: boolean): boolean {
    if (!this._active) return false;
    return this.mux.sendForSubscription(this, {
      approved,
      operationId: this.operationId,
      toolCallId,
      type: 'tool_confirmation',
    });
  }

  sendUserInput(requestId: string, content: string): boolean {
    if (!this._active) return false;
    return this.mux.sendForSubscription(this, {
      content,
      operationId: this.operationId,
      requestId,
      type: 'user_input',
    });
  }

  unsubscribe(): void {
    this.end();
  }

  // ─── Called by the mux ───

  /** @internal */
  emit<K extends keyof OperationSubscriptionEvents>(
    event: K,
    ...args: Parameters<OperationSubscriptionEvents[K]>
  ): void {
    if (!this._active) return;
    this.listeners.emit(event, ...args);
  }

  /** @internal The hub rejected the subscription or the token was refused. */
  fail(reason: string): void {
    if (!this._active) return;
    this.listeners.emit('auth_failed', reason);
    this.end();
  }

  /** @internal A (re)subscribe was sent: its replay starts now. */
  beginReplay(): void {
    this.terminalEchoGuard.beginReplay();
  }

  /** @internal */
  handleMessage(message: MuxOperationMessage): void {
    if (!this._active) return;

    // Per-op numeric dedup: the hub may deliver an event twice across a
    // reconnect (replay + a live copy that raced the resubscribe).
    if ('id' in message) {
      const seq = Number(message.id);
      if (Number.isFinite(seq)) {
        if (seq <= this.lastSeq) return;
        this.lastSeq = seq;
        this._lastEventId = message.id;
      }
    }

    switch (message.type) {
      case 'agent_event': {
        // The envelope already names the channel this event came down, so the
        // hub omits `event.operationId` whenever it would repeat it — on a busy
        // run that id is the single most repeated string on the wire. Restore
        // it here, once, so every reader downstream keeps seeing the field it
        // has always seen. A mirrored member event still carries its own id,
        // which differs from the envelope's and is therefore never omitted.
        const agentEvent: AgentStreamEvent = message.event.operationId
          ? message.event
          : { ...message.event, operationId: message.operationId };
        // A member's mirrored terminal must not end the supervisor's
        // subscription — only THIS op's terminal (or one with no operationId,
        // legacy gateway) is terminal here. Mirrors v1 exactly.
        const isOwnTerminal =
          isSessionTerminalEvent(agentEvent) &&
          (!agentEvent.operationId || agentEvent.operationId === this.operationId);
        this.terminalEchoGuard.observe(agentEvent);
        this.listeners.emit('agent_event', agentEvent);
        if (isOwnTerminal) this.finish({ source: 'agent_event' });
        break;
      }

      case 'session_complete': {
        // A member's mirrored terminal echoed back as the end of this op — see
        // `MirroredTerminalEchoGuard`.
        if (this.terminalEchoGuard.consumeEcho('session_complete')) break;
        this.finish({ source: 'raw_session_complete' });
        break;
      }

      case 'status_change': {
        if (
          isTerminalStatus(message.status) &&
          this.terminalEchoGuard.consumeEcho('status_change', message.status)
        )
          break;
        this.listeners.emit('status_change', message.status);
        if (isTerminalStatus(message.status)) {
          this.finish({ source: 'status_change', status: message.status });
        }
        break;
      }

      case 'resume_complete': {
        this.listeners.emit('resume_complete', {
          gap: message.gap,
          pending: message.pending,
          status: message.status,
        });
        // `pending` = the op DO has not seen `init` yet; the hub replays later.
        // Non-terminal status = the run is alive, keep streaming. Never guess
        // completion from silence (see v1 AgentStreamClient).
        if (
          !message.pending &&
          isTerminalStatus(message.status) &&
          // A status left by a mirrored member's terminal — see
          // `MirroredTerminalEchoGuard.isStaleResumeStatus`.
          !this.terminalEchoGuard.isStaleResumeStatus(message.status, { gap: message.gap })
        ) {
          this.finish({ source: 'resume_status', status: message.status });
          break;
        }
        if (!message.pending) this.terminalEchoGuard.endReplay();
        break;
      }

      case 'tool_confirmation_request': {
        this.listeners.emit('tool_confirmation_request', message);
        break;
      }

      case 'input_request': {
        this.listeners.emit('input_request', message);
        break;
      }

      case 'subscribe_failed': {
        this.fail(message.reason);
        break;
      }

      case 'error': {
        this.listeners.emit('error', new Error(`${message.code}: ${message.message}`));
        break;
      }
    }
  }

  /** @internal Connection-level status fan-out. */
  notifyStatus(status: ConnectionStatus): void {
    if (!this._active || this._status === status) return;
    this._status = status;
    this.listeners.emit('status_changed', status);
  }

  // ─── Internals ───

  private finish(completion: AgentStreamSessionCompletion): void {
    if (!this._active) return;
    this.listeners.emit('session_complete', completion);
    this.end();
  }

  private end(): void {
    if (!this._active) return;
    this._active = false;
    this.mux.removeSubscription(this);
    if (this._status !== 'disconnected') {
      this._status = 'disconnected';
      this.listeners.emit('status_changed', 'disconnected');
    }
    this.listeners.emit('disconnected');
    this.listeners.clear();
  }
}

// ─── GatewayMuxClient ───

/**
 * One WebSocket per user (protocol v2). Every operation is multiplexed over
 * it via `subscribe` / `unsubscribe`; the hub replays each op's missed events
 * (from the per-op `lastEventId`) before `resume_complete`, so subscriptions
 * emit in arrival order with no client-side resume buffering.
 *
 * Protocol reference: packages/agent-gateway-client/PROTOCOL_V2.md §4, §6.
 */
/**
 * Linear-time trailing-slash strip (a `/\/+$/` regex is flagged as polynomial
 * ReDoS on untrusted input by CodeQL, and the gateway URL comes from server
 * config).
 */
const trimTrailingSlashes = (value: string): string => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* '/' */) end--;
  return value.slice(0, end);
};

const stripHttpScheme = (value: string): string => {
  if (value.startsWith('https://')) return value.slice('https://'.length);
  if (value.startsWith('http://')) return value.slice('http://'.length);
  return value;
};

export class GatewayMuxClient {
  private ws: WebSocket | null = null;
  private _status: GatewayMuxStatus = 'disconnected';
  private intentionalDisconnect = false;
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private connectGeneration = 0;
  private connectInFlight = false;
  private connectWaiters: Array<{ reject: (error: Error) => void; resolve: () => void }> = [];
  private connectDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private missedHeartbeats = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private consecutiveAuthFailures = 0;
  /** Dials that never reached `ready`, since the last one that did. */
  private consecutiveDialFailures = 0;
  /** Whether the socket now being torn down ever reached `ready`. */
  private currentDialReachedReady = false;
  private hasReachedReady = false;
  private declaredUnavailable = false;
  private browserListenersInstalled = false;

  private readonly subscriptions = new Map<string, Set<OperationSubscriptionImpl>>();
  private readonly documentChannels = new Map<string, DocumentChannelHandler>();
  private toolResultQueue: Array<{
    at: number;
    message: MuxToolResultMessage;
    subscription: OperationSubscriptionImpl;
  }> = [];
  private readonly listeners = new ListenerMap('GatewayMuxClient');

  private readonly gatewayUrl: string;
  private readonly getToken: () => Promise<string>;
  private readonly clientId: string;
  private readonly capabilities: string[];
  private readonly clientVersion?: string;
  private readonly autoReconnect: boolean;
  private readonly connectTimeoutMs?: number;
  private readonly heartbeatIntervalMs: number;
  private readonly keepAlive: boolean;
  private readonly maxDialFailures: number;

  constructor(options: GatewayMuxClientOptions) {
    this.gatewayUrl = options.gatewayUrl;
    this.getToken = options.getToken;
    this.clientId = options.clientId ?? randomClientId();
    this.capabilities = options.capabilities ?? [];
    this.clientVersion = options.clientVersion;
    this.autoReconnect = options.autoReconnect ?? true;
    this.connectTimeoutMs = options.connectTimeoutMs;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL;
    this.keepAlive = options.keepAlive ?? false;
    this.maxDialFailures = options.maxDialFailures ?? MAX_CONSECUTIVE_DIAL_FAILURES;
  }

  // ─── Public API ───

  get status(): GatewayMuxStatus {
    return this._status;
  }

  /** True once this mux gave up on protocol v2 (see the `unavailable` event). */
  get isUnavailable(): boolean {
    return this.declaredUnavailable;
  }

  on<K extends keyof GatewayMuxClientEvents>(
    event: K,
    listener: GatewayMuxClientEvents[K],
  ): () => void {
    return this.listeners.on(event, listener as Listener);
  }

  /**
   * Open the socket (idempotent). Resolves once the hub's `ready` arrives;
   * rejects if `disconnect()` is called or auth gives up before that.
   */
  connect(): Promise<void> {
    this.clearIdleClose();
    if (this.declaredUnavailable)
      return Promise.reject(new Error('GatewayMuxClient is unavailable'));
    if (this._status === 'connected') return Promise.resolve();
    const promise = new Promise<void>((resolve, reject) => {
      this.connectWaiters.push({ reject, resolve });
    });
    this.ensureConnection();
    return promise;
  }

  /** A channel already owns a lease via its subscription. Only explicit callers
   * of connect() need a waiter that can outlive the last channel. */
  private ensureConnection(): void {
    if (this.declaredUnavailable) return;
    this.intentionalDisconnect = false;
    this.installBrowserListeners();
    // A pending backoff timer already owns the next attempt; don't bypass it.
    if (!this.ws && !this.connectInFlight && !this.reconnectTimer) void this.doConnect();
  }

  /**
   * Close the socket and stop reconnecting. Subscriptions are kept and are
   * resubscribed on the next `connect()`; the owner decides their lifetime.
   */
  disconnect(): void {
    this.intentionalDisconnect = true;
    this.connectGeneration++;
    this.connectInFlight = false;
    this.cleanup();
    this.setStatus('disconnected');
    this.broadcastStatus('disconnected');
    this.rejectWaiters(new Error('GatewayMuxClient disconnected'));
    this.listeners.emit('disconnected');
  }

  /**
   * Subscribe to one operation's stream. Connects the socket if needed; the
   * `subscribe` message is (re)sent whenever the socket becomes ready.
   */
  subscribe(operationId: string, options: OperationSubscribeOptions = {}): OperationSubscription {
    this.clearIdleClose();
    const subscription = new OperationSubscriptionImpl(this, operationId, options);
    let set = this.subscriptions.get(operationId);
    if (!set) {
      set = new Set();
      this.subscriptions.set(operationId, set);
    }
    set.add(subscription);

    if (this.isReady()) {
      this.sendSubscribe(subscription);
    } else {
      subscription.notifyStatus(this.reconnectTimer ? 'reconnecting' : 'connecting');
      this.ensureConnection();
    }
    return subscription;
  }

  /**
   * Join a page collaboration room over this socket. One channel per
   * document; the handler re-subscribes from `onReady` after every reconnect.
   */
  openDocument(documentId: string, handler: DocumentChannelHandler): DocumentChannel {
    this.clearIdleClose();
    this.documentChannels.set(documentId, handler);

    if (this.isReady()) {
      queueMicrotask(() => {
        if (this.documentChannels.get(documentId) === handler) handler.onReady();
      });
    } else {
      this.ensureConnection();
    }

    return {
      close: () => {
        if (this.documentChannels.get(documentId) !== handler) return;
        this.documentChannels.delete(documentId);
        this.sendMessage({ documentId, type: 'doc_unsubscribe' });
        if (this.isIdle()) this.scheduleIdleClose();
      },
      isReady: () => this.isReady(),
      send: (message) => this.sendMessage(message),
    };
  }

  // ─── Subscription callbacks (internal) ───

  /** @internal */
  removeSubscription(subscription: OperationSubscriptionImpl): void {
    const set = this.subscriptions.get(subscription.operationId);
    if (!set?.delete(subscription)) return;
    this.toolResultQueue = this.toolResultQueue.filter(
      (entry) => entry.subscription !== subscription,
    );
    if (set.size === 0) {
      this.subscriptions.delete(subscription.operationId);
      this.sendMessage({ operationId: subscription.operationId, type: 'unsubscribe' });
    }
    // A lazily-dialed mux has no reason to stay up once nothing is subscribed;
    // the next `subscribe` redials. `keepAlive` muxes are owned by the page.
    if (this.isIdle()) this.scheduleIdleClose();
  }

  /** Nothing subscribed, nobody awaiting `connect()`, and not asked to stay up. */
  private isIdle(): boolean {
    return (
      !this.keepAlive &&
      this.subscriptions.size === 0 &&
      this.documentChannels.size === 0 &&
      this.connectWaiters.length === 0
    );
  }

  /**
   * Close on the next tick, not synchronously: an unsubscribe immediately
   * followed by a subscribe (the adapter's `reconnect()`) must reuse the socket.
   */
  private scheduleIdleClose(): void {
    if (this.idleCloseTimer) return;
    this.idleCloseTimer = setTimeout(() => {
      this.idleCloseTimer = null;
      if (this.isIdle()) this.disconnect();
    }, 0);
  }

  private clearIdleClose(): void {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
  }

  /**
   * Remove and return the tool results still queued for an operation.
   *
   * `sendForSubscription` reports a queued result as sent, so the caller that
   * produced it will not retry. An owner moving the operation to another
   * transport (the v1 fallback after `unavailable`) must take these first and
   * deliver them itself — unsubscribing drops them, and the server would then
   * sit on the tool call until it times out. Expired entries are not returned.
   */
  takePendingToolResults(operationId: string): ToolResultPayload[] {
    const now = Date.now();
    const taken: ToolResultPayload[] = [];
    this.toolResultQueue = this.toolResultQueue.filter((entry) => {
      if (entry.message.operationId !== operationId) return true;
      if (now - entry.at <= TOOL_RESULT_TTL) {
        const { operationId: _operationId, type: _type, ...payload } = entry.message;
        taken.push(payload);
      }
      return false;
    });
    return taken;
  }

  /** @internal Send now, or queue `tool_result` (TTL 120s) until the socket is ready. */
  sendForSubscription(subscription: OperationSubscriptionImpl, message: MuxClientMessage): boolean {
    if (this.sendMessage(message)) return true;
    if (message.type === 'tool_result') {
      this.toolResultQueue.push({ at: Date.now(), message, subscription });
      return true;
    }
    return false;
  }

  // ─── Connection logic ───

  /** A token can settle in the microtask before the idle-close timer fires.
   * A replacement subscription added synchronously still owns this dial. */
  private finishTokenRequest(generation: number): boolean {
    if (generation !== this.connectGeneration) return false;
    this.connectInFlight = false;
    if (!this.isIdle()) return true;
    this.disconnect();
    return false;
  }

  private async doConnect(): Promise<void> {
    if (this.declaredUnavailable) return;
    if (this.intentionalDisconnect || this.ws || this.connectInFlight || this.isIdle()) return;
    const generation = ++this.connectGeneration;
    this.connectInFlight = true;
    this.clearReconnectTimer();
    this.setStatus('connecting');
    // Before the token round trip, not after: minting is part of the dial, and
    // a `getToken` that keeps rejecting is exactly the "this deployment cannot
    // serve v2" case the budget exists for. Left set from the previous socket,
    // those attempts would never count and the page would retry forever.
    this.currentDialReachedReady = false;
    this.armConnectDeadline(generation);

    let token: string;
    try {
      token = await this.getToken();
    } catch (error) {
      if (!this.finishTokenRequest(generation)) return;
      this.listeners.emit(
        'error',
        error instanceof Error ? error : new Error('Failed to obtain gateway token'),
      );
      this.handleConnectionLost(undefined, true);
      return;
    }
    if (!this.finishTokenRequest(generation)) return;

    try {
      const ws = new WebSocket(this.buildWsUrl(token));
      ws.onmessage = this.handleMessage;
      ws.onclose = this.handleClose;
      ws.onerror = this.handleError;
      this.ws = ws;
    } catch (error) {
      console.error('[GatewayMuxClient] Failed to create WebSocket:', error);
      this.handleConnectionLost();
    }
  }

  /** See `GatewayMuxClientOptions.connectTimeoutMs`. */
  private armConnectDeadline(generation: number): void {
    this.clearConnectDeadline();
    if (!this.connectTimeoutMs) return;
    this.connectDeadlineTimer = setTimeout(() => {
      this.connectDeadlineTimer = null;
      if (generation !== this.connectGeneration || this.currentDialReachedReady) return;
      const awaitingToken = this.connectInFlight;
      // Supersede the attempt: a token that still arrives is dropped.
      this.connectGeneration++;
      this.connectInFlight = false;
      this.closeWebSocket();
      this.listeners.emit(
        'error',
        new Error(
          awaitingToken
            ? 'Timed out obtaining gateway token'
            : 'Timed out waiting for the gateway to get ready',
        ),
      );
      this.handleConnectionLost(undefined, awaitingToken);
    }, this.connectTimeoutMs);
  }

  private clearConnectDeadline(): void {
    if (this.connectDeadlineTimer) {
      clearTimeout(this.connectDeadlineTimer);
      this.connectDeadlineTimer = null;
    }
  }

  private buildWsUrl(token: string): string {
    const params = new URLSearchParams({ token, clientId: this.clientId });
    if (this.clientVersion) params.set('clientVersion', this.clientVersion);
    if (this.capabilities.length > 0) params.set('capabilities', this.capabilities.join(','));
    const query = params.toString();
    // If the URL already has a ws/wss protocol, use it directly
    if (this.gatewayUrl.startsWith('ws://') || this.gatewayUrl.startsWith('wss://')) {
      return `${trimTrailingSlashes(this.gatewayUrl)}/v2/ws?${query}`;
    }
    // Otherwise convert http(s) to ws(s)
    const wsProtocol = this.gatewayUrl.startsWith('https') ? 'wss' : 'ws';
    const host = trimTrailingSlashes(stripHttpScheme(this.gatewayUrl));
    return `${wsProtocol}://${host}/v2/ws?${query}`;
  }

  // ─── WebSocket event handlers ───

  private handleMessage = (event: MessageEvent): void => {
    let message: MuxServerMessage;
    try {
      message = JSON.parse(event.data as string) as MuxServerMessage;
    } catch (error) {
      console.error('[GatewayMuxClient] Failed to parse message:', error);
      return;
    }

    switch (message.type) {
      case 'ready': {
        this.clearConnectDeadline();
        this.reconnectAttempt = 0;
        this.consecutiveAuthFailures = 0;
        this.consecutiveDialFailures = 0;
        this.currentDialReachedReady = true;
        this.hasReachedReady = true;
        this.setStatus('connected');
        this.startHeartbeat();
        // Subscribe before flushing: the hub rejects op messages from a
        // connection that is not subscribed to the op.
        for (const set of this.subscriptions.values()) {
          for (const subscription of set) this.sendSubscribe(subscription);
        }
        this.flushToolResults();
        for (const handler of this.documentChannels.values()) handler.onReady();
        this.listeners.emit('connected');
        this.resolveWaiters();
        break;
      }

      case 'heartbeat_ack': {
        this.missedHeartbeats = 0;
        break;
      }

      case 'channel_changed': {
        this.listeners.emit('channel_changed', message);
        break;
      }

      case 'user_changed': {
        this.listeners.emit('user_changed', message);
        break;
      }

      case 'op_lifecycle': {
        this.listeners.emit('lifecycle', message);
        break;
      }

      case 'error': {
        const { operationId } = message;
        if (operationId && this.subscriptions.has(operationId)) {
          this.route({ ...message, operationId });
        } else {
          this.listeners.emit('error', new Error(`${message.code}: ${message.message}`));
        }
        break;
      }

      default: {
        if (message.type.startsWith('doc_')) {
          const doc = message as MuxDocServerMessage;
          this.documentChannels.get(doc.documentId)?.onMessage(doc);
          break;
        }
        this.route(message as MuxOperationMessage);
      }
    }
  };

  private route(message: MuxOperationMessage): void {
    const set = this.subscriptions.get(message.operationId);
    if (!set) return;
    // Copy: a terminal message removes the subscription mid-iteration.
    for (const subscription of set) subscription.handleMessage(message);
  }

  private handleClose = (event: CloseEvent | undefined): void => {
    this.stopHeartbeat();
    this.ws = null;

    if (this.intentionalDisconnect) return;

    if (event?.code === AUTH_CLOSE_CODE) {
      this.consecutiveAuthFailures++;
      if (this.consecutiveAuthFailures >= MAX_CONSECUTIVE_AUTH_FAILURES) {
        this.failAuth(event.reason || 'auth_failed');
        return;
      }
      // Token refused: refresh it (getToken runs on every attempt) and retry now.
      this.handleConnectionLost(0);
      return;
    }

    this.handleConnectionLost();
  };

  private handleError = (): void => {
    // The close event will follow; just emit the error
    this.listeners.emit('error', new Error('Gateway WebSocket error'));
  };

  private handleConnectionLost(delayOverride?: number, tokenFailed = false): void {
    this.clearConnectDeadline();
    // Once v2 has worked, failed network dials indicate an outage, not missing
    // protocol support. Keep backing off so a Gateway restart can recover.
    // Token minting still has a finite budget: the API may have been removed,
    // and explicit 4401 refusals retain their separate auth failure budget.
    const failedDial =
      delayOverride === undefined &&
      !this.currentDialReachedReady &&
      (tokenFailed || !this.hasReachedReady);
    if (failedDial) this.consecutiveDialFailures++;

    // Retrying a deployment that cannot serve v2 at all only spins: give the
    // owner the chance to fall back instead.
    if (
      failedDial &&
      this.consecutiveDialFailures >= this.maxDialFailures &&
      this.listeners.has('unavailable')
    ) {
      this.markUnavailable(`no usable connection after ${this.consecutiveDialFailures} attempts`);
      return;
    }

    // An idle lazy mux that loses its socket just stays down (see isIdle).
    if (this.autoReconnect && !this.intentionalDisconnect && !this.isIdle()) {
      this.scheduleReconnect(delayOverride);
      return;
    }
    this.setStatus('disconnected');
    this.broadcastStatus('disconnected');
    this.rejectWaiters(new Error('Gateway connection lost'));
    this.listeners.emit('disconnected');
  }

  private failAuth(reason: string): void {
    // With a fallback listener attached, a refused token is a v2 problem, not
    // the end of the run: the v1 socket mints its own per-operation token from
    // a different endpoint, so hand the subscriptions back intact.
    if (this.listeners.has('unavailable')) {
      this.markUnavailable(reason);
      return;
    }

    this.cleanup();
    // Detach the subscriptions before failing them: `fail` unsubscribes, and an
    // idle-close from `removeSubscription` must not race this teardown.
    const failed = [...this.subscriptions.values()].flatMap((set) => [...set]);
    this.subscriptions.clear();
    for (const subscription of failed) subscription.fail(reason);
    this.toolResultQueue = [];
    this.setStatus('disconnected');
    this.rejectWaiters(new Error(`Gateway auth failed: ${reason}`));
    this.listeners.emit('disconnected');
  }

  /**
   * Terminal for this mux: stop dialing and tell the owner to fall back.
   *
   * Subscriptions are deliberately left alone — they are not failed and no
   * terminal status is broadcast, because the owner re-establishes each
   * operation on the v1 transport and a `session_complete` here would end the
   * run instead.
   */
  private markUnavailable(reason: string): void {
    if (this.declaredUnavailable) return;
    this.declaredUnavailable = true;
    this.intentionalDisconnect = true;
    this.connectGeneration++;
    this.connectInFlight = false;
    this.cleanup();
    this.setStatus('disconnected');
    this.rejectWaiters(new Error(`Gateway mux unavailable: ${reason}`));
    console.error('[GatewayMuxClient] protocol v2 unavailable: %s', reason);
    this.listeners.emit('unavailable', reason);
  }

  // ─── Heartbeat ───

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      this.missedHeartbeats++;
      if (this.missedHeartbeats > MAX_MISSED_HEARTBEATS) {
        console.error(
          `[GatewayMuxClient] Missed ${this.missedHeartbeats} heartbeat acks, forcing reconnect`,
        );
        this.stopHeartbeat();
        this.closeWebSocket();
        this.handleConnectionLost();
        return;
      }
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(HEARTBEAT_WIRE);
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // ─── Reconnection (exponential backoff with full jitter) ───

  private scheduleReconnect(delayOverride?: number): void {
    this.clearReconnectTimer();

    const cap = Math.min(MAX_RECONNECT_DELAY, INITIAL_RECONNECT_DELAY * 2 ** this.reconnectAttempt);
    const delay = delayOverride ?? Math.floor(Math.random() * cap);
    this.reconnectAttempt++;

    this.setStatus('connecting');
    this.broadcastStatus('reconnecting');
    this.listeners.emit('reconnecting', delay);
    for (const set of this.subscriptions.values()) {
      for (const subscription of set) subscription.emit('reconnecting', delay);
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.doConnect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** `online` / tab-visible: skip the remaining backoff and dial now. */
  private reconnectNow = (): void => {
    if (this.intentionalDisconnect || !this.autoReconnect) return;
    if (this.ws || this.connectInFlight) return;
    if (this.isIdle()) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.clearReconnectTimer();
    void this.doConnect();
  };

  private installBrowserListeners(): void {
    if (this.browserListenersInstalled) return;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this.reconnectNow);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.reconnectNow);
    }
    this.browserListenersInstalled = true;
  }

  private removeBrowserListeners(): void {
    if (!this.browserListenersInstalled) return;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.reconnectNow);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.reconnectNow);
    }
    this.browserListenersInstalled = false;
  }

  // ─── Status ───

  private setStatus(status: GatewayMuxStatus): void {
    if (this._status === status) return;
    this._status = status;
    this.listeners.emit('status_changed', status);
    for (const handler of this.documentChannels.values()) handler.onStatus?.(status);
  }

  private broadcastStatus(status: ConnectionStatus): void {
    for (const set of this.subscriptions.values()) {
      for (const subscription of set) subscription.notifyStatus(status);
    }
  }

  private resolveWaiters(): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) waiter.resolve();
  }

  private rejectWaiters(error: Error): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }

  // ─── Helpers ───

  private isReady(): boolean {
    return this._status === 'connected' && this.ws?.readyState === WebSocket.OPEN;
  }

  private sendSubscribe(subscription: OperationSubscriptionImpl): void {
    const sent = this.sendMessage({
      ...(subscription.executor ? { executor: true } : {}),
      ...(subscription.lastEventId ? { lastEventId: subscription.lastEventId } : {}),
      operationId: subscription.operationId,
      type: 'subscribe',
    });
    if (!sent) return;
    subscription.beginReplay();
    subscription.notifyStatus('connected');
    subscription.emit('connected');
  }

  private flushToolResults(): void {
    const queue = this.toolResultQueue;
    this.toolResultQueue = [];
    const now = Date.now();
    for (const entry of queue) {
      if (now - entry.at > TOOL_RESULT_TTL || !entry.subscription.active) continue;
      if (!this.sendMessage(entry.message)) this.toolResultQueue.push(entry);
    }
  }

  private sendMessage(data: MuxClientMessage): boolean {
    if (this.isReady()) {
      this.ws!.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  private closeWebSocket(): void {
    if (!this.ws) return;
    // Remove handlers to prevent handleClose from firing after manual close
    this.ws.onopen = null;
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.onerror = null;
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(1000, 'Client disconnect');
    }
    this.ws = null;
  }

  private cleanup(): void {
    this.clearConnectDeadline();
    this.clearIdleClose();
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.removeBrowserListeners();
    this.closeWebSocket();
  }
}
