import type {
  AgentStreamClientEvents,
  AgentStreamEvent,
  ConnectionStatus,
  SessionStatus,
  ToolResultMessage,
} from '../types';

// ─── Protocol v2: Client → Hub ───

export interface MuxSubscribeMessage {
  executor?: boolean;
  lastEventId?: string;
  operationId: string;
  type: 'subscribe';
}

export interface MuxUnsubscribeMessage {
  operationId: string;
  type: 'unsubscribe';
}

/** Auto-answered by the hub's WebSocket auto-response pair; never wakes the DO. */
export interface MuxHeartbeatMessage {
  type: 'heartbeat';
}

export interface MuxToolResultMessage extends Omit<ToolResultMessage, 'type'> {
  operationId: string;
  type: 'tool_result';
}

export interface MuxToolConfirmationMessage {
  approved: boolean;
  operationId: string;
  toolCallId: string;
  type: 'tool_confirmation';
}

export interface MuxUserInputMessage {
  content: string;
  operationId: string;
  requestId: string;
  type: 'user_input';
}

export type MuxDocClientMessage =
  | { documentId: string; epoch?: string; stateVector?: string; type: 'doc_subscribe' }
  /** A page's Loro room: `version` is the client doc's encoded version vector. */
  | { crdt: 'loro'; documentId: string; epoch?: string; type: 'doc_subscribe'; version?: string }
  | { documentId: string; type: 'doc_unsubscribe' }
  | { bootstrap?: true; documentId: string; seq: number; type: 'doc_update'; update: string }
  | {
      clientID: number;
      documentId: string;
      state: Record<string, unknown> | null;
      type: 'doc_awareness';
    }
  /** Loro presence: an EphemeralStore update, base64. */
  | { documentId: string; state: string; type: 'doc_awareness' };

export interface MuxDocAwarenessEntry {
  clientID: number;
  state: Record<string, unknown> | null;
}

/** How close the room's page is to its size cap; `full` refuses anything that adds content. */
export type MuxDocCapacity = 'full' | 'near_full' | 'ok';

export type MuxDocServerMessage =
  | {
      access: 'edit' | 'view';
      awareness?: MuxDocAwarenessEntry[];
      /** Set by a Loro room, whose `update` is a Loro snapshot or update. */
      crdt?: 'loro';
      bootstrap: boolean;
      bootstrapped: boolean;
      /** Absent from gateways that predate the size cap. */
      capacity?: MuxDocCapacity;
      documentId: string;
      epoch: string;
      reset: boolean;
      type: 'doc_synced';
      update: string;
    }
  | { documentId: string; type: 'doc_update'; update: string }
  | { capacity: MuxDocCapacity; documentId: string; type: 'doc_capacity' }
  | { documentId: string; seq: number; type: 'doc_ack' }
  /** The room's page is stored again after a `char_limit_exceeded` refusal. */
  | { documentId: string; type: 'doc_char_limit_cleared' }
  | ({ documentId: string; type: 'doc_awareness' } & MuxDocAwarenessEntry)
  /** Presence in a Loro room: an EphemeralStore update, base64. */
  | { documentId: string; state: string; type: 'doc_awareness' }
  | {
      /**
       * Length the room's page would have, with `code: 'char_limit_exceeded'`:
       * the server refused to store it for the plan's per-page limit.
       */
      actual?: number;
      code: string;
      documentId: string;
      /** Per-page character limit, with `code: 'char_limit_exceeded'`. */
      limit?: number;
      message: string;
      plan?: string;
      type: 'doc_error';
    };

export interface DocumentChannelHandler {
  onMessage: (message: MuxDocServerMessage) => void;
  /** The socket (re)reached `ready`: the channel must subscribe again. */
  onReady: () => void;
  onStatus?: (status: GatewayMuxStatus) => void;
}

export interface DocumentChannel {
  close: () => void;
  isReady: () => boolean;
  send: (message: MuxDocClientMessage) => boolean;
}

/** See `ClientMessage` in ../types for why `interrupt` is not sendable here. */
export type MuxClientMessage =
  | MuxDocClientMessage
  | MuxHeartbeatMessage
  | MuxSubscribeMessage
  | MuxToolConfirmationMessage
  | MuxToolResultMessage
  | MuxUnsubscribeMessage
  | MuxUserInputMessage;

// ─── Protocol v2: Hub → Client ───

export interface MuxReadyMessage {
  connectionId: string;
  protocol: 2;
  type: 'ready';
  userId: string;
}

export interface MuxAgentEventMessage {
  /**
   * `event.operationId` may differ from `operationId` (mirrored member event),
   * and is OMITTED when it would repeat it. `GatewayMuxClient` fills it back in
   * from the envelope before emitting, so readers never see the gap.
   */
  event: AgentStreamEvent;
  id: string;
  operationId: string;
  type: 'agent_event';
}

export interface MuxSessionCompleteMessage {
  id: string;
  operationId: string;
  summary?: unknown;
  type: 'session_complete';
}

export interface MuxStatusChangeMessage {
  id: string;
  operationId: string;
  status: SessionStatus;
  type: 'status_change';
}

export interface MuxToolConfirmationRequestMessage {
  id: string;
  operationId: string;
  tool: unknown;
  toolCallId: string;
  type: 'tool_confirmation_request';
}

export interface MuxInputRequestMessage {
  id: string;
  operationId: string;
  prompt: unknown;
  requestId: string;
  type: 'input_request';
}

export interface MuxResumeCompleteMessage {
  gap: boolean;
  operationId: string;
  /** The op DO has not received `init` yet; the hub will replay once it does. */
  pending?: boolean;
  status?: SessionStatus;
  type: 'resume_complete';
}

export interface MuxSubscribeFailedMessage {
  operationId: string;
  reason: 'forbidden' | 'invalid';
  type: 'subscribe_failed';
}

export interface MuxOperationMeta {
  agentId?: string;
  groupId?: string;
  mirrorToOperationId?: string;
  parentOperationId?: string;
  rootOperationId?: string;
  scope?: string;
  taskId?: string;
  threadId?: string;
  topicId?: string;
}

export interface MuxOpLifecycleMessage {
  at: number;
  meta?: MuxOperationMeta;
  operationId: string;
  status: SessionStatus | 'gone';
  summary?: unknown;
  type: 'op_lifecycle';
}

export interface MuxHeartbeatAckMessage {
  type: 'heartbeat_ack';
}

/** Public-view invalidation only. Re-fetch through the membership-authorized Channel API. */
export interface MuxChannelChangedMessage {
  channelId: string;
  type: 'channel_changed';
}

/** Something of the user's own changed (`topic`, e.g. `contacts`). Re-fetch it through the API. */
interface MuxUserChangedMessage {
  topic: string;
  type: 'user_changed';
}

export interface MuxErrorMessage {
  code: string;
  message: string;
  operationId?: string;
  type: 'error';
}

export type MuxServerMessage =
  | MuxDocServerMessage
  | MuxAgentEventMessage
  | MuxChannelChangedMessage
  | MuxErrorMessage
  | MuxHeartbeatAckMessage
  | MuxInputRequestMessage
  | MuxOpLifecycleMessage
  | MuxReadyMessage
  | MuxResumeCompleteMessage
  | MuxSessionCompleteMessage
  | MuxStatusChangeMessage
  | MuxSubscribeFailedMessage
  | MuxToolConfirmationRequestMessage
  | MuxUserChangedMessage;

/** Hub → client messages that are addressed to one operation subscription. */
export type MuxOperationMessage =
  | Exclude<Extract<MuxServerMessage, { operationId: string }>, MuxOpLifecycleMessage>
  | (MuxErrorMessage & { operationId: string });

// ─── Client options ───

export interface GatewayMuxClientOptions {
  /** Auto-reconnect with per-op lastEventId resubscribe (default: true) */
  autoReconnect?: boolean;
  /**
   * What this client does with messages that only some clients understand, sent
   * as `capabilities` on the WebSocket URL. A gateway asks no other client.
   */
  capabilities?: string[];
  /** Stable id for this tab; the hub tags the connection with it. Random when omitted. */
  clientId?: string;
  /** Client build version, sent as `clientVersion` on the WebSocket URL for version gating. */
  clientVersion?: string;
  /**
   * Deadline for one dial, from minting the token to the hub's `ready`
   * (default: none). An attempt that misses it — a `getToken` that never
   * settles, a socket that opens but never gets `ready` — is abandoned and
   * handled like a lost connection: it counts toward `maxDialFailures` while
   * protocol v2 has not worked yet, and is redialed with backoff.
   */
  connectTimeoutMs?: number;
  /** Gateway URL base (e.g. https://gateway.lobehub.com); the client appends `/v2/ws`. */
  gatewayUrl: string;
  /** Called before EVERY connect attempt; must return a fresh user JWT. */
  getToken: () => Promise<string>;
  /** Heartbeat period in ms (default: 30_000). Sends exactly `{"type":"heartbeat"}`. */
  heartbeatIntervalMs?: number;
  /**
   * Keep the socket up even while nothing is subscribed (default: false).
   * Off: the socket is closed once the last subscription ends and a lost idle
   * socket is not redialed (the next `subscribe` dials again). On: a page-wide
   * mux dialed on app entry stays up and is redialed on `online` / tab-visible
   * even with nothing subscribed.
   */
  keepAlive?: boolean;
  /**
   * Consecutive dial failures after which the mux declares itself unavailable
   * and emits `unavailable` instead of retrying forever (default: 3).
   *
   * Only honoured when someone listens for `unavailable`: a standalone client
   * with no fallback keeps its original behaviour (retry with backoff).
   */
  maxDialFailures?: number;
}

export type GatewayMuxStatus = 'connected' | 'connecting' | 'disconnected';

export interface GatewayMuxClientEvents {
  channel_changed: (event: MuxChannelChangedMessage) => void;
  connected: () => void;
  disconnected: () => void;
  error: (error: Error) => void;
  lifecycle: (lifecycle: MuxOpLifecycleMessage) => void;
  reconnecting: (delay: number) => void;
  status_changed: (status: GatewayMuxStatus) => void;
  /**
   * This deployment cannot serve protocol v2 to this client: the token could
   * not be minted, `/v2/ws` is not there, or the hub refused the token past
   * the auth-retry budget. Terminal — the mux stops dialing and the owner is
   * expected to fall back to the v1 per-operation socket.
   */
  unavailable: (reason: string) => void;
  user_changed: (event: MuxUserChangedMessage) => void;
}

// ─── Operation subscription ───

export type ToolResultPayload = Omit<ToolResultMessage, 'type'>;

export interface ResumeCompleteInfo {
  gap: boolean;
  pending?: boolean;
  status?: SessionStatus;
}

export interface OperationSubscribeOptions {
  /** Run local `tool_execute` requests on this tab (the tab that started the run). */
  executor?: boolean;
  /** Last event id already applied; the hub replays only newer events. */
  lastEventId?: string;
}

/**
 * Per-operation events. A superset of the v1 `AgentStreamClientEvents` so a
 * subscription can stand in for an `AgentStreamClient` in the store.
 */
export interface OperationSubscriptionEvents extends AgentStreamClientEvents {
  input_request: (request: MuxInputRequestMessage) => void;
  resume_complete: (info: ResumeCompleteInfo) => void;
  status_change: (status: SessionStatus) => void;
  tool_confirmation_request: (request: MuxToolConfirmationRequestMessage) => void;
}

export interface OperationSubscription {
  /** True until `unsubscribe()` or a terminal signal ends this subscription. */
  readonly active: boolean;
  /** Highest event id applied so far (empty string before any event). */
  readonly lastEventId: string;
  on: <K extends keyof OperationSubscriptionEvents>(
    event: K,
    listener: OperationSubscriptionEvents[K],
  ) => () => void;
  operationId: string;
  sendToolConfirmation: (toolCallId: string, approved: boolean) => boolean;
  /** Queued while the socket is down (TTL 120s) and flushed after resubscribe. */
  sendToolResult: (result: ToolResultPayload) => boolean;
  sendUserInput: (requestId: string, content: string) => boolean;
  /** Connection state as seen by this operation (v1 `connectionStatus` parity). */
  readonly status: ConnectionStatus;
  unsubscribe: () => void;
}
