import type {
  AgentStreamClient,
  AgentStreamEvent,
  AgentStreamSessionCompletion,
  ConnectionStatus,
} from '@lobechat/agent-gateway-client';
import type { AgentHarness, ConversationContext, ModelWait } from '@lobechat/types';

import type { TurnSubscription } from './turnSubscription';

export interface GatewayConnection {
  /**
   * Cancellation is deliberately absent: the Gateway never carries a stop. The
   * op DO ignores an `interrupt` frame on both protocol versions, and a stop
   * also has to cancel device/hetero processes and settle the operation +
   * topic rows — work only the server can do. Stopping a run goes through
   * `cancelOperation`, whose handler calls `aiAgent.interruptTask`.
   */
  client: Pick<
    AgentStreamClient,
    'connect' | 'disconnect' | 'on' | 'reconnect' | 'sendToolResult' | 'updateToken'
  >;
  /** Transport-private state must stay outside Immer's recursive store graph. */
  getTurn?: () => TurnSubscription;
  status: ConnectionStatus;
  /** Invalidate callbacks before another transport takes over this subscription. */
  supersede?: () => void;
}

export interface ConnectGatewayParams {
  /**
   * Present on the agent-share visitor surface. Routes the `auth_expired`
   * token refresh through `shareChat.refreshGatewayToken` — the owner-scoped
   * refresh cannot see the creator-owned share topic.
   */
  agentShareId?: string;
  /** The subscription follows an answer to a parked Go turn, which may not go on yet. */
  answered?: boolean;
  engine?: AgentHarness;
  /**
   * This tab started the run, so it is the one that executes the run's local
   * `tool_execute` requests. `false` for a passive reconnect. Only the
   * multiplexed transport carries it to the hub; the
   * v1 per-operation socket is always the executor.
   */
  executor?: boolean;
  /**
   * Gateway WebSocket URL (e.g. https://agent-gateway.lobehub.com)
   */
  gatewayUrl: string;
  /**
   * Last event id this operation has already applied. Set when the stream is
   * picked up from another transport, so the resume replays only what came
   * after it instead of re-delivering events the run already handled.
   */
  lastEventId?: string;
  /** Local runtime operation that owns this subscription (preserved across protocol fallback). */
  localOperationId?: string;
  /** That the model keeps the run waiting, as read before the socket opens. */
  modelWait?: ModelWait | null;
  observer?: boolean;
  /**
   * Callback for each agent event received
   */
  onEvent?: (event: AgentStreamEvent) => void;
  /**
   * Called when the session completes (agent_runtime_end or session_complete).
   *
   * `succeeded` is true only for a clean `agent_runtime_end`; callers use it to
   * avoid stomping the `unread` status a background completion writes (the
   * completion's `markTopicUnread` and this terminal `active` write
   * partition the cases by `succeeded && !viewing`).
   *
   * `completion` identifies a raw session close versus an authoritative terminal
   * resume status. It is absent when auth failure or a terminal agent event drove
   * cleanup.
   *
   * `terminalReceived` is true when a terminal agent event (`agent_runtime_end` /
   * `error`) was processed — meaning the gateway event handler already completed
   * the op via the shared run lifecycle, so `onSessionComplete` is pure transport
   * cleanup. When false (terminal-missing: `session_complete` / `auth_failed` /
   * token-refresh failure arrived with no terminal agent event), the callback must
   * itself complete the op as the explicit fallback so it never sticks `running`.
   *
   * `authFailed` is true when the close was driven by the gateway rejecting auth
   * (`auth_failed`, or a failed `auth_expired` token refresh) — an authoritative
   * "this op no longer exists on the server" signal. Reconnect callers use it to
   * distinguish a genuinely-dead op (clear the persisted marker) from a bare
   * `resume_complete` terminal status, which can fire for a still-running op the
   * gateway DO has no live session for (e.g. heterogeneous CC) and must NOT clear.
   */
  onSessionComplete?: (info: {
    authFailed: boolean;
    completion?: AgentStreamSessionCompletion;
    succeeded: boolean;
    terminalReceived: boolean;
  }) => void;
  /**
   * Called when this operation's subscription ends WITHOUT its terminal frame
   * ("silent end") — the socket dropped and will not redial, the DO's event
   * buffer hibernated away, or a resumed op never replied with a status. The
   * transport cannot tell that apart from a transient drop that will reconnect
   * and finish, so it defers to the caller, which reconciles against the server's
   * own reservation of the topic.
   *
   * Return `true` once the run is provably over: the transport then fires the
   * terminal-missing `onSessionComplete`, so the op, the input state and the
   * topic row settle through the one shared path. Return `false` (or omit the
   * callback) to keep waiting — a reconnect or a later terminal frame will finish
   * the run.
   *
   * A run retired this way settles as a NON-clean completion, exactly like the
   * `auth_failed` close: without the terminal frame its outcome is unknown, so
   * the topic is retired to `active` rather than `unread`. Losing a possible
   * unread mark is the accepted price for never leaving the op stuck `running`.
   */
  onSilentEnd?: () => boolean | Promise<boolean>;
  /**
   * The operation ID returned by execAgent
   */
  operationId: string;
  /**
   * Enable resume buffering for reconnect scenarios (default: false)
   */
  resumeOnConnect?: boolean;
  threadId?: string | null;
  /**
   * Auth token for the Gateway
   */
  token: string;
  /**
   * Topic this op runs against. Used to refresh the Gateway JWT via
   * `aiAgentService.refreshGatewayToken(topicId)` when the server signals
   * `auth_expired`. Every Gateway op has a topic, so this is required.
   */
  topicId: string;
}

export interface ReconnectToGatewayOperationParams extends Pick<
  ConversationContext,
  'workspaceSlug'
> {
  /**
   * Agent that owns the rendered conversation. Callers outside the agent route
   * (task detail / home run drawer) MUST pass it: `activeAgentId` is whatever
   * the last agent page left behind — `undefined` on the home surface — and the
   * streamed messages would land in a `main_undefined_<topicId>` bucket nobody
   * renders, leaving a connected-but-frozen panel.
   */
  agentId?: string;
  /**
   * Present on the agent-share visitor surface. Routes the token refresh and
   * cancellation through the share-authorized `shareChat` procedures instead
   * of the owner-scoped ones: a visitor has no owner-scoped access to the
   * creator's topic/operation rows, and the Gateway channel is registered
   * under the VISITOR's id, so only a visitor-signed token can reconnect it
   * — see `shareChat.refreshGatewayToken`'s JSDoc.
   */
  agentShareId?: string;
  assistantMessageId: string;
  engine?: AgentHarness;
  generation?: number;
  heteroType?: string | null;
  operationId: string;
  scope?: string;
  /** Server start time, retained on reconnect before the messages load. */
  startedAt?: string;
  threadId?: string | null;
  topicId: string;
  turnId?: string;
}
