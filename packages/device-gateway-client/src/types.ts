import type { McpElicitationCall } from '@lobechat/mcp-elicitation/types';
import type {
  AgentRunCredential,
  CodexCollaborationMode,
  DeviceMetricSample,
  HeteroBrainExecTarget,
  HeteroBuiltinTools,
  HeteroCallerTool,
  HeteroHandToolsMode,
  HeteroPermissionMode,
} from '@lobechat/types';

// ─── Device Info ───

/** A single live gateway WebSocket connection belonging to a device. */
export interface DeviceConnection {
  /** Freeform routing label, e.g. `desktop` / `desktop-dev` / `cli` / `cli-dev`. */
  channel?: string;
  connectedAt: number;
  /** Per-install random UUID — the gateway's stale-connection dedupe key. */
  connectionId: string;
  /**
   * The client's `User-Agent` from its WebSocket handshake, naming the app and
   * its version (e.g. `LobeHub Desktop/2.3.8-canary.1`, `Lobot Desktop/0.1.1`).
   * Absent from gateways that predate it and from clients that send none.
   */
  userAgent?: string;
}

/**
 * The connection the gateway sent an agent run to. One device can hold several
 * connections at once (two desktop apps, the desktop app and `lh connect`), so
 * the device id alone does not say which app and version ran the run.
 */
export type AgentRunConnection = Pick<DeviceConnection, 'channel' | 'connectionId' | 'userAgent'>;

/**
 * A device as surfaced by the gateway `/api/device/devices` endpoint. Keyed by
 * the stable `deviceId` (one entry per physical machine); the live WS sessions
 * are nested under `channels` so a single device can hold several at once
 * (e.g. desktop app + `lh connect` both connected).
 */
export interface GatewayDevice {
  channels: DeviceConnection[];
  /** Most recent channel's connect time. */
  connectedAt: number;
  deviceId: string;
  hostname: string;
  platform: string;
}

export interface DeviceSystemInfo {
  arch: string;
  /**
   * Human-readable name of the shell that runCommand uses on this device
   * (e.g. "PowerShell 7+ (pwsh)"). Optional for protocol compatibility with
   * older devices that do not report it.
   */
  defaultShell?: string;
  desktopPath: string;
  documentsPath: string;
  downloadsPath?: string;
  homePath: string;
  musicPath?: string;
  picturesPath?: string;
  /** Native agent protocol versions supported by this live connection; absent on older clients.
   * `codex-app-server-v1` runs `lh hetero exec --codex-app-server` with native turn provenance.
   */
  supportedAgentRuntimes?: string[];
  /**
   * MCP features this client's tunneled MCP calls support; absent on older
   * clients. `'apps'`: it runs a call with the options of
   * {@link GatewayMcpCallOptions} and answers the `readMcpUiResource` RPC, so
   * the server may keep the MCP Apps view a result names and relay the view's
   * own calls and reads. A client without it gets plain results only.
   */
  supportedMcpFeatures?: GatewayMcpFeature[];
  /**
   * Tunneled tool-call kinds this client runs beyond plain `'tool'` calls
   * (e.g. `'mcp'`); absent on older clients. The desktop app runs MCP calls
   * without reporting it — the server routes those to it by channel.
   */
  supportedToolCallTypes?: GatewayToolCallType[];
  /** Opt-in tool identifiers supported by this client; absent on older clients. */
  supportedTools?: string[];
  userDataPath: string;
  videosPath?: string;
  workingDirectory: string;
}

// ─── WebSocket Protocol Messages (mirrors the device-gateway service's types) ───

// Client → Server
/** What this client can do beyond tool calls, declared in the auth message. */
export interface DeviceCapabilities {
  /** Takes the ticket of an MCP call and fetches the call from the LobeHub server itself. */
  mcpV1?: boolean;
  /** Speaks the device-streaming protocol; `desktop` / `simulator` say which sources it can publish. */
  streaming?: { desktop: boolean; simulator: boolean };
  /** Serves the terminal RPCs. Only the Go gateway asks; the other one tries. */
  terminalRpc?: boolean;
  /** Stops a tool call when the gateway sends `tool_call_cancel`. */
  toolCallCancelV1?: boolean;
}

export interface AuthMessage {
  capabilities?: DeviceCapabilities;
  clientVersion?: string;
  serverUrl?: string;
  token: string;
  tokenType?: 'apiKey' | 'jwt' | 'serviceToken';
  type: 'auth';
}

export interface HeartbeatMessage {
  type: 'heartbeat';
}

export interface ToolCallResponseMessage {
  requestId: string;
  result: {
    content: string;
    error?: string;
    /**
     * Wall time the tool actually took ON THE DEVICE, by the device's own
     * clock. The server can only observe the whole dispatch round trip
     * (publish → gateway → device → callback → redis), so without this number
     * there is no way to tell a slow tool from slow transport — which is the
     * entire question when deciding whether to move the agent loop local.
     *
     * Optional: an older device, or a gateway that does not forward the field,
     * simply leaves it absent.
     */
    executionTimeMs?: number;
    state?: unknown;
    success: boolean;
  };
  type: 'tool_call_response';
}

export interface MessageApiResponseMessage {
  requestId: string;
  result: {
    content: string;
    error?: string;
    success: boolean;
  };
  type: 'message_api_response';
}

/** A batch of machine health samples; the gateway stores them for two days. */
export interface DeviceMetricsMessage {
  batchId: string;
  samples: DeviceMetricSample[];
  type: 'device_metrics';
}

/**
 * The late, final result of a tool call whose reply said the device would keep
 * watching it (`state.completionWatch: true`). Keyed by the call's operation
 * and tool call ids; the gateway forwards it only for a call the server
 * registered for completion, and answers with a {@link ToolCallCompletionAckMessage}.
 */
export interface ToolCallCompletionMessage {
  operationId: string;
  result: ToolCallResponseMessage['result'];
  toolCallId: string;
  type: 'tool_call_completion';
}

// Server → Client
/**
 * - `delivered`: the server took the result; stop.
 * - `rejected`: nobody wants it any more (expired, unknown, refused); stop.
 * - `retry`: the server could not take it yet; send the same message again later.
 */
export type ToolCallCompletionAckStatus = 'delivered' | 'rejected' | 'retry';

export interface ToolCallCompletionAckMessage {
  operationId: string;
  reason?: string;
  status: ToolCallCompletionAckStatus;
  toolCallId: string;
  type: 'tool_call_completion_ack';
}

export interface DeviceMetricsAckMessage {
  accepted: number;
  batchId: string;
  type: 'device_metrics_ack';
}

export interface HeartbeatAckMessage {
  type: 'heartbeat_ack';
}

export interface AuthSuccessMessage {
  type: 'auth_success';
}

export interface AuthFailedMessage {
  reason: string;
  type: 'auth_failed';
}

export interface AuthExpiredMessage {
  type: 'auth_expired';
}

/** An MCP feature a device client reports in `supportedMcpFeatures`. */
export type GatewayMcpFeature = 'apps';

/**
 * How a tunneled MCP call runs, as `MCPService.callTool` runs one in the
 * server: whether MCP Apps are on for the user, and whether an MCP App view
 * (or a thread entrypoint) made it. Sent only to a client that reports `'apps'`
 * in `supportedMcpFeatures`; an older one ignores the field and runs the call
 * as a plain model call.
 */
export interface GatewayMcpCallOptions {
  /** An MCP App view's `tools/call`: only tools visible to the app run, media stays inline. */
  fromApp?: boolean;
  /** A thread entrypoint's call: only a tool that declares one runs, with `{}`. */
  fromEntrypoint?: boolean;
  /** The session announces MCP Apps, a result names its view. Left out by servers that predate them. */
  mcpApps?: boolean;
}

/**
 * Stdio MCP connection params forwarded to the device for a tunneled MCP tool
 * call. The cloud server can't spawn the user's local MCP binary, so the
 * command/args/env travel to the device, which spawns and calls it locally.
 */
export interface GatewayMcpStdioParams {
  args: string[];
  command: string;
  elicitation?: McpElicitationCall;
  env?: Record<string, string>;
  /** How the call runs; see {@link GatewayMcpCallOptions}. */
  mcpCall?: GatewayMcpCallOptions;
  name: string;
  protocolVersion?: 'legacy' | '2026-07-28';
  type: 'stdio';
}

/**
 * HTTP MCP connection params forwarded to the device for a tunneled MCP tool
 * call. Used for endpoints only the device's network can reach (localhost /
 * LAN MCP servers) — the cloud server's fetch would fail. Credentials are
 * decrypted server-side and forwarded verbatim; the device stores nothing.
 */
export interface GatewayMcpHttpParams {
  auth?: { accessToken?: string; token?: string; type: 'none' | 'bearer' | 'oauth2' };
  elicitation?: McpElicitationCall;
  headers?: Record<string, string>;
  /** How the call runs; see {@link GatewayMcpCallOptions}. */
  mcpCall?: GatewayMcpCallOptions;
  name: string;
  protocolVersion?: 'legacy' | '2026-07-28';
  transport?: 'sse' | 'streamable';
  type: 'http';
  url: string;
}

/** MCP connection params for a tunneled call — discriminated on `type`. */
export type GatewayMcpParams = GatewayMcpStdioParams | GatewayMcpHttpParams;

/**
 * How the device should execute a tunneled tool call. Explicit so routing never
 * depends on structural sniffing (e.g. "does `params` exist?") — the gateway
 * relays every call over one `tool-call` channel, so the discriminator must be
 * a dedicated field, not the shape of the payload.
 *
 * `'tool'` is the generic builtin/local-system call; `'mcp'` is a tunneled
 * stdio MCP call. Open to future kinds (e.g. `'skill'`).
 */
export type GatewayToolCallType = 'tool' | 'mcp';

/**
 * Server → gateway registration for a call's late result (see
 * {@link ToolCallCompletionMessage}). The gateway posts the device's completion
 * to `callbackUrl` with its service token, so only the server may set it.
 */
export interface GatewayToolCallCompletion {
  callbackUrl: string;
  toolCallId: string;
  /** How long the gateway keeps the registration; later completions are rejected. */
  ttlMs: number;
}

/**
 * Gateway → server body posted to {@link GatewayToolCallCompletion.callbackUrl}.
 * `userId` / `workspaceId` are the principal the call was dispatched under.
 */
export interface GatewayToolCallCompletionCallback {
  deviceId: string;
  operationId: string;
  result: ToolCallResponseMessage['result'];
  toolCallId: string;
  userId?: string;
  workspaceId?: string;
}

export interface ToolCallRequestMessage {
  /**
   * Present when the server can take this call's final result later, as a
   * {@link ToolCallCompletionMessage}: a `runCommand` that outlives its wait
   * window then parks the run instead of having the model poll. The device
   * opts in per call by answering with `state.completionWatch: true`; a device
   * that ignores the field keeps the old reply-only behaviour.
   */
  completion?: { toolCallId: string };
  /** Operation that triggered the call, propagated by the gateway for tracing. */
  operationId?: string;
  requestId: string;
  /** Per-call timeout (ms) the gateway forwards; clients pass it through. */
  timeout?: number;
  toolCall: {
    apiName: string;
    arguments: string;
    identifier: string;
    /** MCP connection params (stdio or http) — present only when `type === 'mcp'`. */
    params?: GatewayMcpParams;
    /**
     * Routing discriminator. `'mcp'` → the device's local MCP client (spawns
     * the stdio server); `'tool'` (or omitted, for back-compat with older
     * servers) → the builtin local-system tool switch.
     */
    type?: GatewayToolCallType;
  };
  type: 'tool_call_request';
}

/** Stops the call that this connection received under the same request ID. */
export interface ToolCallCancelMessage {
  requestId: string;
  type: 'tool_call_cancel';
}

export interface MessageApiRequestMessage {
  api: {
    apiName: string;
    payload: Record<string, unknown>;
    platform: string;
  };
  requestId: string;
  type: 'message_api_request';
}

// Server → Client
export interface SystemInfoRequestMessage {
  requestId: string;
  type: 'system_info_request';
}

// Client → Server
export interface SystemInfoResponseMessage {
  requestId: string;
  result: {
    success: boolean;
    systemInfo?: DeviceSystemInfo;
  };
  type: 'system_info_response';
}

// ─── Generic device RPC (server-internal method forwarding) ───
// Unlike tool calls, RPCs are server-initiated operations the LLM never sees
// (e.g. workspace-init scans). The gateway relays them opaquely, correlating by
// `requestId`, so new device methods need no per-method gateway route — only a
// new entry in the device-side RPC dispatcher.

// Server → Client
export interface RpcRequestMessage {
  /** Name of the device-side method to invoke (e.g. `initWorkspace`). */
  method: string;
  /** JSON-serializable arguments for the method. */
  params?: unknown;
  requestId: string;
  /** Per-call timeout (ms) the gateway forwards; clients pass it through. */
  timeout?: number;
  type: 'rpc_request';
}

// Client → Server
export interface RpcResponseMessage {
  requestId: string;
  result: {
    /** Method return value, present when `success`. */
    data?: unknown;
    error?: string;
    success: boolean;
  };
  type: 'rpc_response';
}

/** Server → Client: open a dedicated binary WebSocket to the per-session exec relay. */
export interface ExecSessionOpenMessage {
  deviceToken: string;
  relayPath: string;
  sessionId: string;
  sessionToken: string;
  type: 'exec_session_open';
}

/** Server → Client: request the desktop to spawn `lh hetero exec`. */
export interface AgentRunRequestMessage {
  /**
   * Sanitized agent-configured env vars (e.g. `CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
   * user-defined vars). Spread below run/account credentials and `LOBEHUB_*`.
   * Omitted by older servers; ignored by older clients.
   */
  agentEnv?: Record<string, string>;
  agentId?: string;
  agentType: string;
  /**
   * Resolved `lh hetero exec` wrapper args, e.g. `--model` / `--effort`.
   * Optional for protocol
   * compatibility with older servers.
   */
  args?: string[];
  /** Seed assistant message that receives terminal state from the CLI run. */
  assistantMessageId?: string;
  /**
   * Brain-Hand `lh device exec` mode: keeps the CLI's native harness inside an
   * isolated empty scratch directory and pre-seeds `sessionDevice` with the
   * user's Hand device and working directory. Only sent to clients advertising
   * `hetero-brain-exec-v1`.
   */
  brainExec?: HeteroBrainExecTarget;
  /** Whether the agent keeps its own tools next to `callerTools`; see `POST /runs`. */
  builtinTools?: HeteroBuiltinTools;
  /**
   * Tools the run's API caller executes itself, mounted on `lobe_cc`. Only sent
   * to a client advertising `hetero-caller-tools-v1`.
   */
  callerTools?: HeteroCallerTool[];
  /**
   * Claude Code subscription account the agent is routed to (its pin, or its
   * auto-balanced pool best-first). The device maps it to a local login and
   * spawns with that login's `CLAUDE_CONFIG_DIR`; a pinned account it holds no
   * login for rejects the run. Optional — omitted for unbound agents, other
   * agent types and older servers; an older device ignores it.
   */
  claudeAccountRouting?: {
    candidates: Array<{ externalAccountId: string; name?: string }>;
    mode: 'balanced' | 'pinned';
  };
  /**
   * Claude Code launch source. The server sends `lobehub` when enabled and an
   * empty string to use Claude Code's default. Omitted by older servers.
   */
  claudeCodeEntrypoint?: string;
  /**
   * Codex subscription account the run is routed to (a pool's pick, always
   * `pinned`). A device holds one Codex login (`$CODEX_HOME`), so it only
   * checks that login against the account and rejects the run on a mismatch.
   * Sent only to a client advertising `codex-account-routing-v1`; omitted
   * for other agent types and older servers.
   */
  codexAccountRouting?: {
    candidates: Array<{ externalAccountId: string; name?: string }>;
    mode: 'balanced' | 'pinned';
  };
  /**
   * Codex Plan switch, forwarded into the same
   * envelope. Sent only to a device advertising `codex-collaboration-mode-v1`.
   */
  collaborationMode?: CodexCollaborationMode;
  /**
   * One-use reference to the credentials the run's requester allowed. A managed device redeems it
   * with its own identity, a computer the requester connected with that person's login; any other
   * device and an older client get nothing for it.
   */
  credentialTicket?: string;
  cwd?: string;
  /**
   * Claude Code: deny tool permission requests with a reason instead of
   * raising cards, because nobody may approve for this run (a share visitor's
   * run on the agent owner's machine). An older `lh` ignores it.
   */
  denyToolPermissions?: boolean;
  /**
   * Brain-hand execution mode: strips Claude Code's native local tools and host
   * settings and mounts direct Hand MCP tools on `lobe_cc` routed to the chosen
   * Hand execution environment. Only sent to clients advertising
   * `hetero-hand-proxy-v1`.
   */
  handTools?: HeteroHandToolsMode;
  /**
   * Image attachments from the user message, as URLs the device can fetch
   * (signed S3 URLs). Appended as image content blocks after the prompt so
   * the CLI gets vision input — mirrors the desktop local-mode
   * `sendPrompt(imageList)` path. Optional — omitted for older servers.
   */
  imageList?: Array<{ id?: string; url: string }>;
  /**
   * Same meaning as {@link workspaceId}. The HTTP dispatch payload uses this
   * name so it is not confused with the device-pool routing `workspaceId`.
   * Naive gateways forward the POST body as-is; devices accept either field.
   */
  ingestWorkspaceId?: string;
  jwt: string;
  operationId: string;
  /**
   * Full system context used only when native resume fails and the device CLI
   * retries with a fresh session. Optional for compatibility with older
   * servers and devices. The gateway relay must preserve this optional field;
   * older deployments safely degrade to a fresh retry without recovery history.
   */
  /**
   * Claude Code permission mode, forwarded into
   * the `lh hetero exec` input envelope. Absent: every action is allowed.
   */
  permissionMode?: HeteroPermissionMode;
  prompt: string;
  resumeFallbackSystemContext?: string;
  resumeSessionId?: string;
  /**
   * Credential the server hands this run instead of installing it on the
   * device (Claude Code only). The device spawns the run with it, never writes
   * it to disk, and it outranks an installed credential and account routing.
   * A secret: never log, persist or echo this field or a message holding it.
   * Optional — omitted for runs on the device's own login and older servers.
   */
  runCredential?: AgentRunCredential;
  /**
   * `POST /runs` `runtimePrompt: 'none'`: the agent gets no `lh` guide, in its
   * prompt or as a Claude Code skill. An older `lh` ignores it and still loads
   * the skill; an older server sends none.
   */
  runtimePrompt?: 'none';
  /**
   * Static context injected before the user prompt (workspace conventions,
   * selected context). The desktop sends it to `lh hetero exec` as the first
   * text block of a content-block array. Optional — omitted for older servers
   * that don't build a device-specific context.
   */
  systemContext?: string;
  /**
   * Appended to the agent's own system prompt (Claude Code only), unlike
   * `systemContext`, which opens the user's turn: the agent's core
   * instruction after LobeHub's rules. Optional — an older server sends none
   * and an older `lh` ignores it.
   */
  systemPrompt?: string;
  topicId: string;
  type: 'agent_run_request';
  /**
   * Workspace that owns the topic. `lh hetero exec` must send this as
   * `X-Workspace-Id` on heteroIngest/heteroFinish; without it the write lands
   * in personal scope and the workspace topic stays `running` with an empty
   * assistant. Optional for older gateways — a workspace-enrolled connection
   * falls back to its own enrollment id.
   */
  workspaceId?: string;
}

// ─── Tunnel registry ───
//
// A registration maps an opaque slug to one device + port, and gives the tunnel
// its public hostname `<port>--<slug>.lobe.sh`. The registry lives in the
// gateway; the server creates, lists and revokes entries through the admin API.

export interface GatewayTunnelRegistration {
  createdAt: number;
  /** userId of whoever opened the tunnel. */
  createdBy: string;
  deviceId: string;
  expiresAt?: number;
  /** Public hostname, e.g. `3000--x7k2p9q8.lobe.sh`. */
  hostname?: string;
  port: number;
  /** Owning principal — the gateway routing key (`user:<id>` / `workspace:<id>`). */
  principal: string;
  slug: string;
}

/**
 * Gateway routing key for a caller. A workspace tunnel is reachable by every
 * member of that workspace; a personal one only by its owner.
 */
export const devicePrincipal = (params: { userId: string; workspaceId?: string }): string =>
  params.workspaceId ? `workspace:${params.workspaceId}` : `user:${params.userId}`;

// ─── HTTP Tunnel Frames ───
//
// A tunnel relays one browser HTTP request to a TCP port on this device as a
// sequence of JSON frames over the device WebSocket, multiplexed by `connId`.
// The browser-facing HTTP semantics live on the gateway; the device only sees
// a target (`127.0.0.1:<port>`) plus a request head and a byte stream.
//
// Flow control is credit-based per direction: each side sends at most
// `TUNNEL_FLOW_WINDOW` unacked bytes and the receiver refills that window with
// `tunnel_ack`. Exceeding the gateway's hard cap tears the tunnel down, so the
// device must pace its response body rather than firing it all at once.
//
// Frame shapes mirror `device-gateway/src/types.ts`; keep both in step.

/** Bytes per `tunnel_data` frame. */
export const TUNNEL_CHUNK_SIZE = 64 * 1024;
/** Unacked bytes one side may have in flight before it must wait. */
export const TUNNEL_FLOW_WINDOW = 512 * 1024;

export interface TunnelRequestHead {
  headers: [string, string][];
  method: string;
  /** Path + query of the target request, e.g. `/api/items?a=1`. */
  path: string;
}

export interface TunnelResponseHead {
  headers: [string, string][];
  status: number;
}

/** Server → Client: open a tunnel to `127.0.0.1:<port>` for one HTTP request. */
export interface TunnelOpenMessage {
  connId: string;
  head: TunnelRequestHead;
  target: {
    host: string;
    port: number;
  };
  type: 'tunnel_open';
}

/** Client → Server: result of a tunnel_open. On success `head` is the response head. */
export interface TunnelOpenAckMessage {
  connId: string;
  error?: string;
  head?: TunnelResponseHead;
  ok: boolean;
  type: 'tunnel_open_ack';
}

/** Both directions: a body chunk. `fin` marks the last chunk of that direction. */
export interface TunnelDataMessage {
  connId: string;
  /** base64-encoded bytes. */
  data: string;
  fin?: boolean;
  seq: number;
  type: 'tunnel_data';
}

/** Both directions: acknowledge `bytes` consumed, refilling the sender's window. */
export interface TunnelAckMessage {
  bytes: number;
  connId: string;
  type: 'tunnel_ack';
}

/** Both directions: tear the tunnel down (abort, error, or peer gone). */
export interface TunnelCloseMessage {
  connId: string;
  reason?: string;
  type: 'tunnel_close';
}

/**
 * Query parameter that carries the entry-ticket JWT on a tunnel link. Not
 * `token`: apps behind a tunnel use `?token=` themselves (Vite's HMR socket).
 * Mirrors `device-gateway/src/types.ts`.
 */
export const TUNNEL_TOKEN_PARAM = '__lobe_tunnel_token';

/** Largest WebSocket message relayed either way; bigger closes with 1009. */
export const TUNNEL_WS_MAX_MESSAGE = 1024 * 1024;

/** Server → Client: open a WebSocket to `127.0.0.1:<port>` (e.g. dev-server HMR). */
export interface TunnelWsOpenMessage {
  connId: string;
  head: {
    /** Offered subprotocols, in the browser's order. */
    protocols: string[];
    /** Path + query, e.g. `/?token=abc`. */
    path: string;
  };
  target: { host: string; port: number };
  type: 'tunnel_ws_open';
}

/** Client → Server: the upstream socket opened (with its subprotocol) or failed. */
export interface TunnelWsOpenAckMessage {
  connId: string;
  error?: string;
  ok: boolean;
  protocol?: string;
  type: 'tunnel_ws_open_ack';
}

/** Both directions: one WebSocket message. `data` is base64 when `binary`. */
export interface TunnelWsDataMessage {
  binary?: boolean;
  connId: string;
  data: string;
  type: 'tunnel_ws_message';
}

/** Both directions: one side closed. */
export interface TunnelWsCloseMessage {
  code?: number;
  connId: string;
  reason?: string;
  type: 'tunnel_ws_close';
}

/** Tunnel frames the gateway sends down to this device. */
export type TunnelServerFrame =
  | TunnelAckMessage
  | TunnelCloseMessage
  | TunnelDataMessage
  | TunnelOpenMessage
  | TunnelWsCloseMessage
  | TunnelWsDataMessage
  | TunnelWsOpenMessage;

/** Tunnel frames this device sends up to the gateway. */
export type TunnelClientFrame =
  | TunnelAckMessage
  | TunnelCloseMessage
  | TunnelDataMessage
  | TunnelOpenAckMessage
  | TunnelWsCloseMessage
  | TunnelWsDataMessage
  | TunnelWsOpenAckMessage;

/** Client → Server: acknowledgement for an agent_run_request. */
export interface AgentRunAckMessage {
  operationId: string;
  reason?: string;
  status: 'accepted' | 'rejected';
  type: 'agent_run_ack';
}

// ─── Device streaming signaling ───

/** `invite`: asks the target to open a pairing session to the sender (see pairInvites). */
export type StreamSignalKind =
  'answer' | 'candidate' | 'close' | 'invite' | 'offer' | 'open' | 'reject';

export interface StreamIceServer {
  credential?: string;
  urls: string | string[];
  username?: string;
}

/** Device → gateway: relayed to `targetDeviceId` of the same personal account. */
export interface StreamSignalMessage {
  kind: StreamSignalKind;
  payload?: unknown;
  sessionId: string;
  targetDeviceId: string;
  type: 'stream_signal';
}

export interface StreamRelayQuota {
  bitrateMbps: number | null;
  fileBytes: number | null;
  remainingBytes: number | null;
}

/**
 * Gateway → device. `fromDeviceId` is stamped by the gateway from the sender's connection. `open`
 * and `ice_servers` carry TURN credentials; `reject` may come from the gateway itself with
 * `payload.reason`.
 */
export interface StreamSignalDeliveryMessage {
  fromDeviceId: string;
  iceServers?: StreamIceServer[];
  kind: StreamSignalKind | 'ice_servers';
  payload?: unknown;
  /**
   * On `open` and `ice_servers` with TURN: what the plan lets this month's relay carry. A relayed
   * session keeps its picture under `bitrateMbps` and its files under `fileBytes`; `null` is no
   * limit. Absent from gateways that do not meter the relay.
   */
  relayQuota?: StreamRelayQuota;
  /** On `open` and `ice_servers`: the account gets no relay, so only a direct connection can work. */
  relayUnavailable?: boolean;
  sessionId: string;
  type: 'stream_signal';
}

export type ClientMessage =
  | AgentRunAckMessage
  | AuthMessage
  | StreamSignalMessage
  | DeviceMetricsMessage
  | HeartbeatMessage
  | MessageApiResponseMessage
  | RpcResponseMessage
  | SystemInfoResponseMessage
  | ToolCallCompletionMessage
  | ToolCallResponseMessage
  | TunnelClientFrame;
export type ServerMessage =
  | AgentRunRequestMessage
  | AuthExpiredMessage
  | AuthFailedMessage
  | AuthSuccessMessage
  | DeviceMetricsAckMessage
  | ExecSessionOpenMessage
  | HeartbeatAckMessage
  | MessageApiRequestMessage
  | RpcRequestMessage
  | StreamSignalDeliveryMessage
  | SystemInfoRequestMessage
  | ToolCallCancelMessage
  | ToolCallCompletionAckMessage
  | ToolCallRequestMessage
  | TunnelServerFrame;

// ─── Client Types ───

export type ConnectionStatus =
  'authenticating' | 'connected' | 'connecting' | 'disconnected' | 'reconnecting';

export interface GatewayClientEvents {
  agent_run_request: (request: AgentRunRequestMessage) => void;
  auth_expired: () => void;
  auth_failed: (reason: string) => void;
  connected: () => void;
  disconnected: () => void;
  error: (error: Error) => void;
  exec_session_open: (request: ExecSessionOpenMessage) => void;
  heartbeat_ack: () => void;
  message_api_request: (request: MessageApiRequestMessage) => void;
  reconnecting: (delay: number) => void;
  /**
   * The gateway closed this connection because another client with the same
   * `connectionId` connected. The client does not reconnect after this.
   */
  replaced: () => void;
  rpc_request: (request: RpcRequestMessage) => void;
  status_changed: (status: ConnectionStatus) => void;
  stream_signal: (message: StreamSignalDeliveryMessage) => void;
  system_info_request: (request: SystemInfoRequestMessage) => void;
  /** A new auth token was taken (from `getToken` before a connect, or `updateToken`). */
  token_changed: (token: string) => void;
  tool_call_cancel: (request: ToolCallCancelMessage) => void;
  tool_call_request: (request: ToolCallRequestMessage) => void;
}
