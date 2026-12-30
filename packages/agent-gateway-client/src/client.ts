import { logGatewayLifecycle } from './lifecycleLog';
import { MirroredTerminalEchoGuard } from './mirroredTerminalEcho';
import { isSessionTerminalEvent } from './terminalEvent';
import type {
  AgentStreamClientEvents,
  AgentStreamClientOptions,
  AgentStreamEvent,
  ClientMessage,
  ConnectionStatus,
  ServerMessage,
  ToolResultMessage,
} from './types';

// ─── Constants ───

const HEARTBEAT_INTERVAL = 30_000; // 30s
const INITIAL_RECONNECT_DELAY = 1000; // 1s
const MAX_RECONNECT_DELAY = 30_000; // 30s
const MAX_MISSED_HEARTBEATS = 3;
const RESUME_FLUSH_DELAY = 500; // 500ms debounce after last resume event

// ─── Typed Event Emitter (browser-compatible, no node:events) ───

type Listener = (...args: any[]) => void;

class TypedEmitter {
  private listeners = new Map<string, Set<Listener>>();

  on(event: string, listener: Listener): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  off(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  protected emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(...args);
      } catch (error) {
        console.error(`[AgentStreamClient] Error in ${event} listener:`, error);
      }
    }
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }
}

// ─── AgentStreamClient ───

/**
 * Browser-compatible WebSocket client for receiving Agent execution events
 * from the Agent Gateway. Supports auto-reconnect with event replay via lastEventId.
 *
 * Protocol reference: apps/cli/src/utils/agentStream.ts
 */
export class AgentStreamClient extends TypedEmitter {
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = INITIAL_RECONNECT_DELAY;
  private missedHeartbeats = 0;
  private _status: ConnectionStatus = 'disconnected';
  private intentionalDisconnect = false;
  private lastEventId = '';
  private sessionEnded = false;

  // Resume buffering: when reconnecting with empty lastEventId, buffer events
  // until resume replay completes, then deduplicate and emit in order.
  private resumeBuffer: Array<{ event: AgentStreamEvent; id?: string }> = [];
  private resumeMode = false;
  private resumeFlushTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly clientId?: string;
  private readonly gatewayUrl: string;
  private readonly operationId: string;
  private readonly autoReconnect: boolean;
  private readonly resumeOnConnect: boolean;
  private token: string;
  private readonly terminalEchoGuard: MirroredTerminalEchoGuard;

  constructor(options: AgentStreamClientOptions) {
    super();
    this.clientId = options.clientId;
    this.gatewayUrl = options.gatewayUrl;
    this.operationId = options.operationId;
    this.token = options.token;
    this.autoReconnect = options.autoReconnect ?? true;
    this.resumeOnConnect = options.resumeOnConnect ?? false;
    this.lastEventId = options.lastEventId ?? '';
    this.terminalEchoGuard = new MirroredTerminalEchoGuard(options.operationId);
  }

  protected override emit(event: string, ...args: unknown[]): void {
    logGatewayLifecycle('AgentStreamClient', this.operationId, event, args);
    super.emit(event, ...args);
  }

  // ─── Public API ───

  get connectionStatus(): ConnectionStatus {
    return this._status;
  }

  /**
   * Subscribe to typed events.
   */
  override on<K extends keyof AgentStreamClientEvents>(
    event: K,
    listener: AgentStreamClientEvents[K],
  ): void {
    super.on(event, listener as Listener);
  }

  /**
   * Unsubscribe from typed events.
   */
  override off<K extends keyof AgentStreamClientEvents>(
    event: K,
    listener: AgentStreamClientEvents[K],
  ): void {
    super.off(event, listener as Listener);
  }

  /**
   * Connect to the Agent Gateway WebSocket.
   */
  connect(): void {
    if (this._status === 'connected' || this._status === 'connecting') return;
    this.intentionalDisconnect = false;
    this.sessionEnded = false;
    this.doConnect();
  }

  /**
   * Disconnect and stop auto-reconnect.
   */
  disconnect(): void {
    this.intentionalDisconnect = true;
    this.cleanup();
    this.setStatus('disconnected');
    this.emit('disconnected');
  }

  /**
   * Send a tool execution result back to the server.
   * Correlated by toolCallId; the server's agent loop is blocked on BLPOP until this arrives.
   * Returns true when the payload was handed off to the WebSocket, false when no live socket
   * is available (caller should fall back to server-side BLPOP timeout).
   */
  sendToolResult(result: Omit<ToolResultMessage, 'type'>): boolean {
    return this.sendMessage({ ...result, type: 'tool_result' });
  }

  /**
   * Update the auth token used for (re)connections.
   * Call this after refreshing an expired JWT, then call `reconnect()`.
   */
  updateToken(token: string): void {
    this.token = token;
  }

  /**
   * Force a reconnect cycle: tear down the current WebSocket and establish a
   * fresh connection (which will re-authenticate with the latest token).
   * Use this after `updateToken()` to recover from `auth_expired`.
   */
  async reconnect(): Promise<void> {
    this.cleanup();
    this.intentionalDisconnect = false;
    this.sessionEnded = false;
    this.reconnectDelay = INITIAL_RECONNECT_DELAY;
    this.doConnect();
  }

  // ─── Connection Logic ───

  private doConnect(): void {
    this.clearReconnectTimer();
    this.setStatus('connecting');

    try {
      const wsUrl = this.buildWsUrl();
      const ws = new WebSocket(wsUrl);

      ws.onopen = this.handleOpen;
      ws.onmessage = this.handleMessage;
      ws.onclose = this.handleClose;
      ws.onerror = this.handleError;

      this.ws = ws;
    } catch (error) {
      console.error('[AgentStreamClient] Failed to create WebSocket:', error);
      this.setStatus('disconnected');
      if (this.autoReconnect && !this.sessionEnded) {
        this.scheduleReconnect();
      }
    }
  }

  private buildWsUrl(): string {
    // If the URL already has a ws/wss protocol, use it directly
    if (this.gatewayUrl.startsWith('ws://') || this.gatewayUrl.startsWith('wss://')) {
      const base = this.gatewayUrl.replace(/\/+$/, '');
      return `${base}/ws?operationId=${encodeURIComponent(this.operationId)}`;
    }
    // Otherwise convert http(s) to ws(s)
    const wsProtocol = this.gatewayUrl.startsWith('https') ? 'wss' : 'ws';
    const host = this.gatewayUrl.replace(/^https?:\/\//, '');
    return `${wsProtocol}://${host}/ws?operationId=${encodeURIComponent(this.operationId)}`;
  }

  // ─── WebSocket Event Handlers ───

  private handleOpen = (): void => {
    this.reconnectDelay = INITIAL_RECONNECT_DELAY;
    this.setStatus('authenticating');
    this.sendMessage({
      ...(this.clientId && { clientId: this.clientId }),
      token: this.token,
      type: 'auth',
    });
  };

  private handleMessage = (event: MessageEvent): void => {
    try {
      const message = JSON.parse(event.data as string) as ServerMessage;

      switch (message.type) {
        case 'auth_success': {
          this.setStatus('connected');
          this.startHeartbeat();

          // Enter resume mode only for explicit reconnect scenarios (page reload).
          // Buffer all events until resume replay completes, then deduplicate and emit.
          // This is NOT enabled for normal first-connect to avoid delaying live streaming.
          //
          // The replay is terminated by an authoritative `resume_complete` (the
          // DO's stored status, which survives hibernation) — that message is
          // what exits resume mode and decides completion. We deliberately do
          // NOT arm a timeout to guess completion from silence: an empty replay
          // no longer means "finished" (the DO may simply have hibernated its
          // event buffer), and guessing was exactly the multi-device
          // false-cancel bug. If `resume_complete` never arrives (e.g. a
          // rolled-back DO that predates the authoritative resume_complete fix), we just keep waiting — a
          // safe, recoverable state, with heartbeat loss still forcing reconnect
          // — instead of cancelling a live run.
          if (this.resumeOnConnect && !this.lastEventId) {
            this.resumeMode = true;
            this.resumeBuffer = [];
          }

          // Request all buffered events (covers events pushed before WS connected).
          // `wantStatus` opts into the authoritative `resume_complete` reply
          // this client knows how to consume it, so a current
          // gateway will hand back the real session status. Legacy gateways
          // ignore the flag and just replay — we then rely on live events, never
          // guessing completion from silence.
          this.terminalEchoGuard.beginReplay();
          this.sendMessage({ lastEventId: this.lastEventId, type: 'resume', wantStatus: true });
          this.emit('connected');
          break;
        }

        case 'auth_failed': {
          this.emit('auth_failed', message.reason);
          this.disconnect();
          break;
        }

        case 'auth_expired': {
          // Token expired but the server kept the socket open. Don't disconnect —
          // the listener will refresh the token and call `reconnect()`.
          this.emit('auth_expired');
          break;
        }

        case 'heartbeat_ack': {
          this.missedHeartbeats = 0;
          break;
        }

        case 'agent_event': {
          const agentEvent: AgentStreamEvent = message.event;
          if (message.id) this.lastEventId = message.id;
          this.terminalEchoGuard.observe(agentEvent);

          // A single WebSocket is multiplexed: alongside this op's events it may
          // carry forwarded events from other operations (e.g. broadcast council
          // members mirrored onto the supervisor's channel). A terminal event
          // ends the SESSION only when it belongs to THIS op — a member
          // finishing must not disconnect the supervisor's socket and stop
          // sibling/supervisor streaming. Events with no operationId (legacy
          // gateway) are treated as this op's, preserving old behavior.
          const isOwnTerminal =
            isSessionTerminalEvent(agentEvent) &&
            (!agentEvent.operationId || agentEvent.operationId === this.operationId);

          if (this.resumeMode) {
            // Buffer events during resume — will be deduplicated and emitted after replay
            this.resumeBuffer.push({ event: agentEvent, id: message.id });
            this.scheduleResumeFlush();

            // Only this op's terminal ends the session (even in resume mode).
            if (isOwnTerminal) {
              this.sessionEnded = true;
              this.flushResumeBuffer();
              this.disconnect();
            }
            break;
          }

          this.emit('agent_event', agentEvent);

          // This op's terminal — session is done, no need to reconnect. A
          // forwarded member terminal is still emitted above (so its handler can
          // finalize that member) but must NOT tear down this connection.
          if (isOwnTerminal) {
            this.sessionEnded = true;
            this.disconnect();
          }
          break;
        }

        case 'resume_complete': {
          // Authoritative status from the DO, sent right after resume replay
          // — this is the definitive end-of-replay marker, so
          // cancel the pending debounce flush and act on it immediately.
          if (this.resumeFlushTimer) {
            clearTimeout(this.resumeFlushTimer);
            this.resumeFlushTimer = null;
          }

          // Emit any events buffered during resume, in order, before deciding.
          if (this.resumeMode) {
            this.flushResumeBuffer();
          }

          const terminal =
            (message.status === 'completed' ||
              message.status === 'error' ||
              message.status === 'interrupted') &&
            // A status left by a mirrored member's terminal, not this op's end.
            !this.terminalEchoGuard.isStaleResumeStatus(message.status);

          if (terminal) {
            this.sessionEnded = true;
            this.emit('session_complete', {
              source: 'resume_status',
              status: message.status,
            });
            this.disconnect();
          }
          // Non-terminal (running / waiting_input / waiting_confirmation): the
          // run is alive. Stay connected and keep streaming live events — do NOT
          // fire session_complete. This is the core fix: a fresh subscriber on a
          // hibernated DO no longer false-completes and clears runningOperation.
          break;
        }

        case 'session_complete': {
          // A member's mirrored terminal, echoed back as the end of THIS
          // session by gateways that end on any `agent_runtime_end`.
          if (this.terminalEchoGuard.consumeEcho('session_complete')) break;
          this.sessionEnded = true;
          // Flush any buffered resume events before disconnecting
          if (this.resumeMode) {
            this.flushResumeBuffer();
          }
          this.emit('session_complete', { source: 'raw_session_complete' });
          this.disconnect();
          break;
        }
      }
    } catch (error) {
      console.error('[AgentStreamClient] Failed to parse message:', error);
    }
  };

  private handleClose = (): void => {
    this.stopHeartbeat();
    this.ws = null;

    if (!this.intentionalDisconnect && this.autoReconnect && !this.sessionEnded) {
      this.setStatus('reconnecting');
      this.scheduleReconnect();
    } else if (this._status !== 'disconnected') {
      this.setStatus('disconnected');
      this.emit('disconnected');
    }
  };

  private handleError = (): void => {
    // The close event will follow; just emit the error
    this.emit('error', new Error(`WebSocket error for operation ${this.operationId}`));
  };

  // ─── Heartbeat ───

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      this.missedHeartbeats++;
      if (this.missedHeartbeats > MAX_MISSED_HEARTBEATS) {
        console.error(
          `[AgentStreamClient] Missed ${this.missedHeartbeats} heartbeat acks, forcing reconnect`,
        );
        this.closeWebSocket();
        this.stopHeartbeat();
        if (this.autoReconnect && !this.sessionEnded) {
          this.setStatus('reconnecting');
          this.scheduleReconnect();
        } else {
          this.setStatus('disconnected');
          this.emit('disconnected');
        }
        return;
      }
      this.sendMessage({ type: 'heartbeat' });
    }, HEARTBEAT_INTERVAL);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // ─── Reconnection (exponential backoff) ───

  private scheduleReconnect(): void {
    this.clearReconnectTimer();

    const delay = this.reconnectDelay;
    this.emit('reconnecting', delay);

    this.reconnectTimer = setTimeout(() => this.doConnect(), delay);
    if (typeof window !== 'undefined') window.addEventListener?.('online', this.reconnectNow);
    if (typeof document !== 'undefined')
      document.addEventListener?.('visibilitychange', this.reconnectNow);

    // Exponential backoff: 1s → 2s → 4s → ... → 30s
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY);
  }

  /**
   * `online` / tab-visible while waiting to retry: dial now. A phone that was offline for a
   * while has backed off to 30 s, and the reply looks stuck for that long after the network returns.
   */
  private reconnectNow = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.doConnect();
  };

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (typeof window !== 'undefined') window.removeEventListener?.('online', this.reconnectNow);
    if (typeof document !== 'undefined')
      document.removeEventListener?.('visibilitychange', this.reconnectNow);
  }

  // ─── Status ───

  private setStatus(status: ConnectionStatus): void {
    if (this._status === status) return;
    this._status = status;
    this.emit('status_changed', status);
  }

  // ─── Resume Buffering ───

  /**
   * Schedule a debounced flush of the resume buffer.
   * Resume replay events arrive in rapid succession; once there's a 500ms gap,
   * we consider the replay done and flush the deduplicated buffer.
   */
  private scheduleResumeFlush(): void {
    if (this.resumeFlushTimer) clearTimeout(this.resumeFlushTimer);
    this.resumeFlushTimer = setTimeout(() => {
      this.flushResumeBuffer();
    }, RESUME_FLUSH_DELAY);
  }

  /**
   * Deduplicate buffered events by event ID and emit them in order.
   */
  private flushResumeBuffer(): void {
    if (!this.resumeMode) return;
    this.resumeMode = false;

    if (this.resumeFlushTimer) {
      clearTimeout(this.resumeFlushTimer);
      this.resumeFlushTimer = null;
    }

    // Deduplicate by event ID, keeping the first occurrence (from resume replay)
    const seen = new Set<string>();
    const deduped: AgentStreamEvent[] = [];

    for (const { event, id } of this.resumeBuffer) {
      const key = id || `${event.type}_${event.stepIndex}_${event.timestamp}`;
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(event);
      }
    }

    this.resumeBuffer = [];

    // Emit deduplicated events in order
    for (const event of deduped) {
      this.emit('agent_event', event);
    }
  }

  // ─── Helpers ───

  private sendMessage(data: ClientMessage): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  private closeWebSocket(): void {
    if (this.ws) {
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
  }

  private cleanup(): void {
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.closeWebSocket();
    if (this.resumeFlushTimer) {
      clearTimeout(this.resumeFlushTimer);
      this.resumeFlushTimer = null;
    }
    this.resumeMode = false;
    this.resumeBuffer = [];
  }
}
