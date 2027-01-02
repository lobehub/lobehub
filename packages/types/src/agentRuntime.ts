import type { AgentShareToolGrant } from './agent/share';
import type { VisitorFenceGrant } from './visitorFence';

/** Request-scoped pricing inputs resolved before model execution. */
export interface ModelPricingContext {
  plan: string;
  scope: 'personal';
}

/** Request-scoped data available to dynamic model router resolution. */
export interface RouterRuntimeRequestContext {
  /**
   * Caller metadata of the request being routed (for example its topic id), so a router can
   * derive per-request channel options such as a sticky-session header.
   */
  metadata?: Record<string, unknown>;
  /** Runtime method being invoked (e.g. `chat`, `textToSpeech`, `cloneVoice`). */
  method?: string;
  model?: string;
  pricingContext?: ModelPricingContext;
}

export enum RequestTrigger {
  /** Agent profile autocomplete: title, description, tags and avatar emoji. */
  AgentMeta = 'agent_meta',
  AgentShare = 'agent_share',
  AgentSignal = 'agent_signal',
  Api = 'api',
  /** Speech-to-text transcription, e.g. voice messages and `lh generate asr`. */
  Asr = 'asr',
  Bot = 'bot',
  /** Agent builder suggestion chips. */
  BuilderSuggestion = 'builder_suggestion',
  /** A person's private summary of a Channel conversation. */
  ChannelSummary = 'channel_summary',
  Chat = 'chat',
  Cli = 'cli',
  /** Context compression summary that replaces older messages in a conversation. */
  ContextCompression = 'context_compression',
  Cron = 'cron',
  Eval = 'eval',
  /** Agent self-evolution: expertise ingestion, domain drafts and consolidation. */
  Expertise = 'expertise',
  FileEmbedding = 'file_embedding',
  /** Follow-up suggestions generated after an assistant reply. */
  FollowUp = 'follow_up',
  /** Image / video generation topic title summaries. */
  GenerationTopicTitle = 'generation_topic_title',
  /** Goal planning: exploration, acceptance criteria drafts and decomposition. */
  Goal = 'goal',
  /** Rolling history summary stored on a topic. */
  HistorySummary = 'history_summary',
  Image = 'image',
  /**
   * A message arrived on one of the agent's own accounts (e.g. mail) and
   * woke it. Mirrors {@link RequestTrigger.Scm}: an external event delivered to
   * an identity the agent owns, rather than a user turn.
   */
  Inbox = 'inbox',
  /** Chat input inline completion suggestions while the user is typing. */
  InputCompletion = 'input_completion',
  McpEvent = 'mcp_event',
  Memory = 'memory',
  MultimodalAnalysis = 'multimodal_analysis',
  /** Text-to-music generation from a music generation topic. */
  Music = 'music',
  /** The user's predicted next message, shown in the empty input after a reply. */
  NextMessageSuggestion = 'next_message_suggestion',
  Notify = 'notify',
  Onboarding = 'onboarding',
  Openapi = 'openapi',
  /** Rewrite of an image / video generation prompt. */
  PromptRewrite = 'prompt_rewrite',
  /** Connectivity check from the provider settings page. */
  ProviderCheck = 'provider_check',
  /** A run the user deferred to a future time (`topic.metadata.scheduledRun`). */
  Scheduled = 'scheduled',
  /** A provider event on a pull request (CI failure, review) woke the agent that opened it. */
  Scm = 'scm',
  SemanticSearch = 'semantic_search',
  SignupEmailLLMReview = 'signup_email_llm_review',
  /** Task runs and their auxiliary calls (briefs, handoff, intent, instructions). */
  Task = 'task',
  /**
   * The creator agent woken in its own conversation to pick up finished task
   * results (`taskResultBridge`). Server-started, but it continues the user's
   * conversation on the main spine, unlike {@link RequestTrigger.Task} runs.
   */
  TaskCallback = 'task_callback',
  /** Thread (sub-topic) title summaries. */
  ThreadTitle = 'thread_title',
  /**
   * @deprecated Legacy bucket for every title summary. New requests use
   * {@link RequestTrigger.TopicTitle}, {@link RequestTrigger.ThreadTitle} or
   * {@link RequestTrigger.GenerationTopicTitle}; kept so historical logs still resolve a label.
   */
  Topic = 'topic',
  /** Server-side topic classification that runs after the auto summary. */
  TopicAnalysis = 'topic_analysis',
  /** Server-side topic auto summary (description + rolling summary). */
  TopicSummary = 'topic_summary',
  /** Chat topic title summaries, both client and server generated. */
  TopicTitle = 'topic_title',
  /** Translation of a chat message or a generation prompt, including language detection. */
  Translate = 'translate',
  /** Text-to-speech synthesis, e.g. `lh generate tts`. */
  Tts = 'tts',
  /** Acceptance verification: plan generation, judging, review prediction and reports. */
  Verify = 'verify',
  Video = 'video',
  /** An Agent run a generic inbound webhook call started. */
  Webhook = 'webhook',
}

/**
 * Everything one shared-agent visitor run carries: WHO the run belongs to
 * (`agentId` / `shareId` / `visitorUserId`), WHAT the visitor is allowed to
 * reach (`allowReadMemory` / `toolGrants` / `knowledgeBaseIds`).
 *
 * Single source of truth for the runtime-side share marker: it is stamped once
 * at operation creation onto `state.metadata.agentShareVisitor` and read back
 * by every later step, so no step has to re-read the share row.
 *
 * SECURITY: never derived from request headers or any other client input — its
 * fields decide both permission and billing, so a client could otherwise forge
 * another user's run. It is always built server-side from the already-resolved
 * share gate.
 *
 * Never hand this object to a billing point as a whole — the permission fields
 * have no place in spend metadata. Project it with
 * {@link toAgentShareVisitorIds} instead.
 */
export interface AgentShareVisitorContext {
  /** The shared agent (`agents.id`) this run executes. */
  agentId: string;
  /**
   * Mirrors `shareConfig.allowReadMemory` so the memory tool's dispatch-time
   * gate (`isShareBlockedDataToolCall`) can be re-applied at
   * `BuiltinToolsExecutor.execute`, the actual unbypassable chokepoint.
   */
  allowReadMemory?: boolean;
  /**
   * Whether this visitor may run on the agent's execution environment, as
   * resolved from `shareConfig.deviceAccess` when the run started. Lets the
   * dispatch-time gates (device builtins, device-only MCP) re-apply the same
   * decision the assembled tool set was built with.
   */
  canUseDevice?: boolean;
  /**
   * The agent's OWN persisted knowledge-base assignment, never derived from
   * visitor input, so `isShareBlockedDataToolCall` can id-scope
   * `viewKnowledgeBase`'s `id` argument. Always empty today (a share grants no
   * knowledge-base access).
   */
  knowledgeBaseIds?: string[];
  /**
   * The `agentShares.id` this run was authorized against — the revocation
   * token re-checked at every step boundary.
   */
  shareId: string;
  /**
   * Mirrors `shareConfig.skillGrants` so the skill runtime can enforce the same
   * per-skill allowlist the operation's skill pool was built from. Absent or
   * empty grants no skill. Carried separately from {@link toolGrants} because a
   * skill grant also governs the no-tool pinned-content path.
   */
  skillGrants?: string[];
  /**
   * Mirrors `shareConfig.toolGrants` so tool runtimes that resolve their
   * target outside `toolManifestMap` (e.g. `activateSkill`) can apply the same allowlist the assembled tool set
   * already enforces.
   */
  toolGrants?: AgentShareToolGrant[];
  /**
   * Set when {@link canUseDevice} means a managed cloud device: the visitor
   * works there behind a fence of their own, in their own directory. Without it
   * a visitor's run is refused on a managed device, so a grant given for the
   * owner's own computer never opens a cloud machine.
   */
  visitorFence?: VisitorFenceGrant;
  /** Server-resolved scope for visitor-funded work. Absence keeps creator funding. */
  visitorScope?: { provider: string; workspaceId: string | null };
  /** The visitor's user id, under which the run's spend is attributed. */
  visitorUserId: string;
}

/**
 * The billing-safe projection of {@link AgentShareVisitorContext}: only the ids
 * needed to attribute a charge, with every permission / redaction field
 * dropped. This is the ONLY shape allowed to reach spend metadata.
 */
export type AgentShareVisitorIds = Pick<
  AgentShareVisitorContext,
  'agentId' | 'shareId' | 'visitorUserId'
>;

/**
 * Project a runtime share marker down to its billing-safe ids. The single
 * allowed way to move an {@link AgentShareVisitorContext} into a
 * {@link SpendOrigin} — never spread the context itself, which also carries
 * permissions that have no place in billing metadata.
 */
export const toAgentShareVisitorIds = (ctx: AgentShareVisitorContext): AgentShareVisitorIds => ({
  agentId: ctx.agentId,
  shareId: ctx.shareId,
  visitorUserId: ctx.visitorUserId,
});

/**
 * Origin attribution carried alongside a request so a billing point that runs
 * outside the originating request (async task, webhook, settle-time charge) can
 * stamp the same origin the synchronous LLM path stamps.
 *
 * Always a plain projection: only the ids needed for attribution travel here,
 * never the originating runtime object, which also carries permissions that
 * have no place in billing metadata.
 */
export interface SpendOrigin {
  /**
   * Present only for a creator-funded visitor run. The JSON key `agentShare` is
   * persisted into spend-log / budget-reservation metadata and queried by
   * `SpendLogModel` — do NOT rename it.
   */
  agentShare?: AgentShareVisitorIds;
  /**
   * Root agent of the agent run that triggered this spend (server-derived,
   * never request input), so async generation counts toward the same agent
   * as the run's LLM calls.
   */
  billingAgentId?: string;
  /**
   * Agent runtime operation whose tool call triggered this spend (server-derived), stamped on the
   * spend log so billed work the operation's own cost does not include, such as an image
   * generation that finishes asynchronously, can be added back to what the run delivered.
   */
  operationId?: string;
  /** Request source, see {@link RequestTrigger}. */
  trigger?: string;
  /** Attribution only. Funding follows this visitor's ordinary account in the named scope. */
  visitorShare?: AgentShareVisitorIds & { workspaceId: string | null };
}

export const shareSpendOrigin = (ctx: AgentShareVisitorContext): SpendOrigin => {
  const ids = toAgentShareVisitorIds(ctx);
  return ctx.visitorScope
    ? { visitorShare: { ...ids, workspaceId: ctx.visitorScope.workspaceId } }
    : { agentShare: ids };
};

/**
 * Drop the server-only {@link SpendOrigin} attribution keys from metadata a
 * client sent. They decide who pays for a call (a share's cap, an agent's
 * budget), so a request must never set them; only the server runtime stamps
 * them. Apply wherever client metadata is forwarded into a model call.
 */
export const omitServerSpendOrigin = <T extends Record<string, unknown>>(
  metadata: T | undefined,
): Omit<T, 'agentShare' | 'billingAgentId' | 'visitorShare'> | undefined => {
  if (!metadata) return undefined;
  const {
    agentShare: _agentShare,
    billingAgentId: _billingAgentId,
    visitorShare: _visitorShare,
    ...rest
  } = metadata;
  return rest;
};

/**
 * Why a run has its engine. Both engines write it in the line `agent.run` that ends a run, so that
 * runs of the rollout can be compared with those of the same kind that it did not bring. It decides
 * nothing.
 */
export interface RunEngineNote {
  /**
   * `draw_hit`: the topic drew with this round, and the share brought it to the Go engine.
   * `draw_miss`: it drew and stayed on the previous engine. Chance alone tells these two apart, so
   * they are the runs to compare.
   * `rollout`: a later round of a topic that a share brought.
   * `rollout_fallback`: such a round, kept on the previous engine.
   * `chosen`: somebody chose the Go engine, for the agent or in the topic.
   */
  by: 'chosen' | 'draw_hit' | 'draw_miss' | 'rollout' | 'rollout_fallback';
  /** What kept the round of a `rollout_fallback` off the Go engine. */
  fallback?: string;
  /** The share at the time of a draw, from 0 to 100. */
  percent?: number;
  /** The share that was drawn against, or that brought the topic. */
  share?: 'existing-topics' | 'new-topics';
}

// ******* Runtime Biz Error ******* //
export const AgentRuntimeErrorType = {
  AgentRuntimeError: 'AgentRuntimeError', // Agent Runtime module runtime error
  /**
   * A run of an external agent CLI (Claude Code, Codex, …) failed. What went wrong is the kind in
   * `HETERO_ERROR_SPECS` and its `H` number, so this code has no entry in `ERROR_CODE_SPECS`.
   * Records written before this code existed carry `AgentRuntimeError` instead.
   */
  HeteroAgentRuntimeError: 'HeteroAgentRuntimeError',
  /**
   * The `parent_id` referenced by an assistant / tool message no longer exists
   * in the database — usually because the user deleted the topic / parent
   * message during operation execution. The conversation chain is broken, so
   * the runtime stops fail-fast instead of letting the next step hit another
   * FK violation. Attributed to `user` (expected on topic deletion), not a
   * harness failure.
   */
  ConversationParentMissing: 'ConversationParentMissing',
  /**
   * The tools array (count or serialized size) exceeds the provider/model
   * limit configured in the model registry (maxToolCount / maxToolPayloadBytes).
   * The harness caught this before dispatching to upstream, so no API call was
   * wasted. The error payload carries diagnostic fields (provider, model,
   * toolCount, maxToolCount, etc.) that the UI can use to surface actionable
   * advice (reduce MCP servers / switch model).
   */
  ExceededToolLimit: 'ExceededToolLimit',
  LocationNotSupportError: 'LocationNotSupportError',
  /**
   * No model provider is configured / enabled for the requested model. Surfaces
   * from `RouterRuntime.resolveRouters` when the router list resolves empty —
   * typically because the user has not added an API key or enabled a provider.
   */
  NoAvailableProvider: 'NoAvailableProvider',

  AccountDeactivated: 'AccountDeactivated',
  /**
   * Short-window rate limit (RPM / TPM / concurrency) hit on the provider side.
   * Transient and retryable — distinct from `InsufficientQuota` which means
   * the account-level balance is exhausted.
   */
  RateLimitExceeded: 'RateLimitExceeded',
  /**
   * @deprecated Use `RateLimitExceeded` instead. The legacy name conflated
   * short-window rate limits with long-term quota exhaustion. Kept as an
   * alias so older callers and stored data continue to resolve via
   * `getErrorCodeSpec` / `isUserSideError`.
   */
  QuotaLimitReached: 'QuotaLimitReached',
  InsufficientQuota: 'InsufficientQuota',

  ModelNotFound: 'ModelNotFound',

  PermissionDenied: 'PermissionDenied',
  /** The provider or relay only serves certain client apps, such as official coding clients. */
  UnsupportedClient: 'UnsupportedClient',
  ExceededContextWindow: 'ExceededContextWindow',

  InvalidProviderAPIKey: 'InvalidProviderAPIKey',
  ProviderBizError: 'ProviderBizError',

  // —— Added by unified error scheme (additive, all attribution-tagged in spec table) ——
  /** Provider returned 503 / overloaded / "high demand" — transient, retryable. */
  ProviderServiceUnavailable: 'ProviderServiceUnavailable',
  /** Network timeout / connection drop talking to the provider. */
  ProviderNetworkError: 'ProviderNetworkError',
  /** Provider timed out while downloading a remote image or file URL; the next attempt may pass. */
  RemoteMediaDownloadTimeout: 'RemoteMediaDownloadTimeout',
  /** Provider cannot fetch a remote image or file URL, or takes none; the same URL fails again. */
  RemoteMediaDownloadFailed: 'RemoteMediaDownloadFailed',
  /** Proxy/router has no channel for the requested model (key pool exhausted, no upstream). */
  NoAvailableChannel: 'NoAvailableChannel',
  /** Upstream content-moderation / safety filter rejected the input or output. */
  ContentModeration: 'ContentModeration',
  /** Model lacks the requested capability (VLM / tool calling / prefill). */
  CapabilityNotSupported: 'CapabilityNotSupported',
  /** Provider rejected the request as malformed (bad JSON, schema validation, etc.). */
  InvalidRequestFormat: 'InvalidRequestFormat',
  /** Upstream rejected the serialized request body as too large (HTTP 413). */
  RequestBodyTooLarge: 'RequestBodyTooLarge',
  /**
   * Upstream rejected the request for carrying more images than the channel allows
   * (e.g. Azure OpenAI caps each request at 50). The limit is per channel, so another
   * route for the same model may still accept the request.
   */
  ExceededImageLimit: 'ExceededImageLimit',
  /**
   * A user-attached file (e.g. audio) is larger than the size this model path can inline.
   * The file is the same on every channel, so retrying or falling back cannot help.
   */
  InputFileTooLarge: 'InputFileTooLarge',
  /**
   * Upstream proxy / gateway layer failed (openresty, litellm, HTML 5xx,
   * Cloudflare 525) — distinct from the provider's own service. Split out of
   * the `ProviderBizError` catch-all.
   */
  UpstreamGatewayError: 'UpstreamGatewayError',
  /**
   * Provider returned a malformed / unparseable payload (Go re-marshal failure,
   * bad tool-call JSON, upstream Python TypeError). Not retryable. Split out of
   * `ProviderBizError`.
   */
  UpstreamMalformedResponse: 'UpstreamMalformedResponse',
  /**
   * A gateway between us and Gemini (old LiteLLM and relays copying it) put the
   * thought signature into the tool call id, which makes the id too long to store.
   */
  ToolCallIdEmbedsThoughtSignature: 'ToolCallIdEmbedsThoughtSignature',
  /**
   * Bare upstream HTTP error with no further context (e.g. "400 status code").
   * The residual provider bucket once the richer codes have had their pass.
   */
  UpstreamHttpError: 'UpstreamHttpError',
  /** User-side misconfiguration (wrong base URL, missing env var, virtual-key allowlist, etc.). */
  UserConfigError: 'UserConfigError',
  /**
   * The platform abandoned an operation that stopped making progress (gateway inactivity
   * watchdog, stale lease, lost running state) — harness-side. Message: `Operation abandoned: <reason>`.
   */
  OperationInactivityTimeout: 'OperationInactivityTimeout',
  /**
   * A server-side LLM call was still streaming when its step invocation was
   * about to be killed by the host, so the harness stopped it. Deterministic
   * enough (long thinking at high effort) that re-running the step would burn
   * the same tokens again, so it is not retried.
   */
  LlmStepTimeout: 'LlmStepTimeout',
  /**
   * The model provider did not start to answer, fell silent in the middle of an
   * answer, or sent next to no output for a long time, so the call was stopped.
   * `body.stage` says which, `body.elapsedMs` how long the call had taken.
   */
  ProviderResponseTimeout: 'ProviderResponseTimeout',

  InvalidOllamaArgs: 'InvalidOllamaArgs',
  /**
   * The provider base URL resolves to a private / reserved network address that
   * the server is not allowed to reach (SSRF protection). The endpoint is only
   * reachable from the user's own device.
   */
  ProviderBaseURLBlocked: 'ProviderBaseURLBlocked',
  /**
   * The model can only be reached from the user's own device, and no open
   * LobeHub client picked up the request (no client declared it can run this
   * provider, or none claimed the call in time). Retrying once a client is
   * open recovers the run.
   */
  ClientLlmExecutorUnavailable: 'ClientLlmExecutorUnavailable',
  /**
   * The device running a relayed model request stopped sending output
   * (closed, refreshed or lost its connection) before the request finished.
   */
  ClientLlmExecutorLost: 'ClientLlmExecutorLost',
  /**
   * A relayed model request on the user's device did not produce its first
   * output, or did not finish, within the allowed time.
   */
  ClientLlmTimeout: 'ClientLlmTimeout',
  OllamaBizError: 'OllamaBizError',
  OllamaServiceUnavailable: 'OllamaServiceUnavailable',

  InvalidBedrockCredentials: 'InvalidBedrockCredentials',
  InvalidVertexCredentials: 'InvalidVertexCredentials',
  StreamChunkError: 'StreamChunkError',
  /**
   * The provider closed the stream without a terminal event (no stop / usage /
   * error), e.g. its connection dropped or its server gave up mid-response.
   * Upstream-owned and transient, unlike `StreamChunkError`, which is a chunk
   * the harness could not parse or process.
   */
  ProviderStreamInterrupted: 'ProviderStreamInterrupted',
  /**
   * The model returned an empty completion — no text content, no tool calls,
   * and ~0 output tokens — typically after a stalled tool loop where it
   * effectively gives up. Retryable: re-issuing the same request usually
   * yields a real response. Without this code the harness silently finalized
   * to `done` and persisted a blank assistant message (empty bubble). See
   * This addresses the "empty completion" failure mode: after a stalled
   * tool loop the model may give up and emit a blank turn with ~0 output
   * tokens, no text, and no tool calls.
   */
  ModelEmptyCompletion: 'ModelEmptyCompletion',
  /**
   * The output-token limit ended the turn before the model wrote any answer,
   * usually because thinking used up the whole limit. Separate from
   * ModelEmptyCompletion because the user can act on it (lower the reasoning
   * effort, raise the limit), while an unchanged retry burns the same tokens.
   */
  ModelOutputLimitReached: 'ModelOutputLimitReached',
  /**
   * The model explicitly refused an otherwise empty completion. This stays
   * separate from ModelEmptyCompletion so users receive an actionable refusal
   * message and operations can distinguish intentional provider behavior from
   * unexplained blank responses.
   */
  ModelRefusal: 'ModelRefusal',
  /**
   * A persistence-layer query / transaction failed (Drizzle "Failed query:
   * …"). Harness-side: the DB write/read or txn could not complete and
   * surfaced as an unhandled error instead of being retried / degraded.
   */
  DatabasePersistError: 'DatabasePersistError',
  /**
   * The Redis / Upstash state store dropped a command mid-flight (ioredis
   * "Command aborted due to connection close", request-size limit, suspended
   * DB, …). Harness-side infra — the agent state layer, not the LLM provider.
   */
  StateStorePersistError: 'StateStorePersistError',
  /**
   * A state-store (Redis / Upstash) READ failed: either a blocking read
   * (XREAD / BLPOP, consuming the agent event stream or waiting on a tool
   * result) was aborted because the caller disconnected ("ERR caller gone"), or
   * the operation's agent state could not be loaded ("Agent state not found for
   * operation …"). System-side read failure, kept distinct from the write-side
   * StateStorePersistError; counts as a failure.
   */
  StateStoreReadError: 'StateStoreReadError',
  /**
   * A context-engine pipeline processor threw while building the prompt
   * context ("Processor [<name>] execution failed"). Harness-side bug in the
   * context assembly stage — the `PipelineError` thrown by
   * `packages/context-engine` (its `error.name` is `PipelineError`, aliased
   * to this code in the spec table).
   */
  ContextEnginePipelineError: 'ContextEnginePipelineError',
  /**
   * A `JSON.parse` inside the harness threw on data the harness itself
   * produced, stored or round-tripped — V8 reports it as `SyntaxError: … in
   * JSON at position N` / `Unexpected end of JSON input`. Always our bug: the
   * value should have been valid JSON by construction, so a failure means some
   * serialization step corrupted or truncated it. Kept out of the
   * `AgentRuntimeError` catch-all so this class stays countable on its own
   * instead of hiding inside the generic fallback bucket.
   */
  HarnessJsonParseError: 'HarnessJsonParseError',

  InvalidGithubToken: 'InvalidGithubToken',
  InvalidGithubCopilotToken: 'InvalidGithubCopilotToken',

  ConnectionCheckFailed: 'ConnectionCheckFailed',

  // ******* Image Generation Error ******* //
  ProviderContentPolicyViolation: 'ProviderContentPolicyViolation',
  ProviderNoImageGenerated: 'ProviderNoImageGenerated',

  InvalidComfyUIArgs: 'InvalidComfyUIArgs',
  ComfyUIBizError: 'ComfyUIBizError',
  ComfyUIServiceUnavailable: 'ComfyUIServiceUnavailable',
  ComfyUIEmptyResult: 'ComfyUIEmptyResult',
  ComfyUIUploadFailed: 'ComfyUIUploadFailed',
  ComfyUIWorkflowError: 'ComfyUIWorkflowError',
  ComfyUIModelError: 'ComfyUIModelError',

  /**
   * @deprecated
   */
  NoOpenAIAPIKey: 'NoOpenAIAPIKey',
} as const;
export type ILobeAgentRuntimeErrorType =
  (typeof AgentRuntimeErrorType)[keyof typeof AgentRuntimeErrorType];

/**
 * True when this error is the platform ending a run that stopped making progress
 * (`Operation abandoned: <reason>`). Such a run is over: nothing it asked for is
 * still being waited on, so a card it left `pending` can no longer be answered.
 */
export const isAbandonedRunError = (error: unknown): boolean =>
  (error as { type?: unknown } | null | undefined)?.type ===
  AgentRuntimeErrorType.OperationInactivityTimeout;

/**
 * Device capability (in `supportedAgentRuntimes`) of a client that honors an
 * agent run's `denyToolPermissions`: its `lh` answers Claude Code's tool
 * permission requests with a deny instead of raising cards. An older client
 * ignores the flag and lets whoever sees the card approve, so a share
 * visitor's Claude Code run only goes to a connection that advertises it.
 */
export const DENY_TOOL_PERMISSIONS_RUNTIME = 'deny-tool-permissions-v1';

/**
 * Device capability of a client whose `lh hetero exec` mounts a run's caller
 * tools (`POST /runs` `tools`) on its `lobe_cc` MCP server. A run that carries
 * caller tools only goes to a connection that advertises it: an older client
 * would run the agent without them.
 */
export const HETERO_CALLER_TOOLS_RUNTIME = 'hetero-caller-tools-v1';

/**
 * Device capability of a client whose `lh hetero exec` enforces Brain-Hand
 * lockdown (`--tools "" --strict-mcp-config --disable-slash-commands --setting-sources ""`,
 * isolated empty cwd) and mounts direct Hand MCP tools on `lobe_cc`. A
 * brain-hand run only dispatches to a connection advertising this capability.
 */
export const HETERO_HAND_PROXY_RUNTIME = 'hetero-hand-proxy-v1';

/**
 * Device capability of a client that supports Brain-Hand execution via
 * `lh device exec` / `lh device read|edit|write|cp`: runs the native CLI
 * harness in an isolated empty scratch directory, pre-binds the Hand device
 * and working directory in `sessionDevice`, and refuses raw OAuth credentials
 * on `LOBEHUB_BRAIN_ONLY=1` nodes.
 */
export const HETERO_BRAIN_EXEC_RUNTIME = 'hetero-brain-exec-v1';

/**
 * Device capability of a client whose `lh connect` holds a per-run upstream
 * credential in memory and exposes an ephemeral `127.0.0.1` loopback proxy
 * authenticated by a per-run random bearer token, so the real credential never
 * enters the spawned CLI's environment or touches disk.
 */
export const HETERO_BRAIN_LOCAL_PROXY_RUNTIME = 'hetero-brain-local-proxy-v1';

/**
 * Device capability of a client whose per-run loopback credential proxy tunnels
 * upstream provider requests through an account-scoped `egressProxy` (SOCKS5 or
 * HTTP(S)) while keeping LobeHub telemetry and renewal calls direct. A server
 * refuses to dispatch a credential with `egressProxy` to a client that does not
 * advertise it so account traffic never silently leaks over the host's default IP.
 */
export const HETERO_BRAIN_EGRESS_PROXY_RUNTIME = 'hetero-brain-egress-proxy-v1';

/**
 * Device capability of a client whose `lh connect` hosts the per-run loopback
 * credential proxy for Codex (`codex-chatgpt-local-proxy`): the ChatGPT access
 * token stays in its memory and Codex reaches it as an `openai-relay` provider.
 */
export const HETERO_CODEX_LOCAL_PROXY_RUNTIME = 'hetero-codex-local-proxy-v1';

/**
 * Device capability of a client whose `lh connect` hosts the per-run loopback
 * credential proxy for Antigravity (`antigravity-oauth-local-proxy`): the
 * Google OAuth access token stays in its memory and `agy` reaches Cloud Code
 * through `CLOUD_CODE_URL` with a placeholder login.
 */
export const HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME = 'hetero-antigravity-local-proxy-v1';

/**
 * Device capability of a client that redeems a run's `credentialTicket` with the login of the
 * person who connected it, so the saved keys they allowed reach a run on their own computer. An
 * older client ignores the ticket there, so an agent on it is told a key card would not help.
 */
export const OWN_RUN_CREDENTIALS_RUNTIME = 'own-run-credentials-v1';

/**
 * Device capability of a client whose `lh hetero exec --codex-app-server` signs Codex in with the
 * access token sent with the run (`AgentRunChatGPTTokensSecret`). An older client rejects a secret
 * type it does not know, so a hosted ChatGPT login only goes to a connection that advertises it.
 */
export const CODEX_HOSTED_LOGIN_RUNTIME = 'codex-hosted-login-v1';

export type HeteroBuiltinTools = 'default' | 'none';

/**
 * Brain-hand execution mode for a locked-down heterogeneous CLI (Claude Code).
 * When set, native local tools and host settings are stripped on the Brain and
 * file/shell operations proxy through first-class MCP tools on `lobe_cc` to
 * the chosen Hand target (`local-system` device or `cloud-sandbox`).
 */
export type HeteroHandToolsMode = 'cloud-sandbox' | 'local-system' | 'none';

/**
 * Host environment metadata for the Hand device in a Brain-Hand run.
 * Mirrors the core locations/platform fields injected in co-located runs so the
 * Brain knows `$HOME`, Desktop/Documents/Downloads, OS, and default shell on
 * Turn 1 without probing the Hand first.
 */
export interface HeteroBrainExecHandSystemInfo {
  arch?: string;
  defaultShell?: string;
  desktopPath?: string;
  documentsPath?: string;
  downloadsPath?: string;
  homePath?: string;
  platform?: string;
}

/**
 * Pre-bound Hand target for a Brain-Hand run operating via `lh device exec` and
 * `lh device read|edit|write|cp`. The Brain CLI keeps its native harness in an
 * isolated empty scratch directory and pre-seeds `sessionDevice` with this
 * target so Turn-1 commands hit the user's device and working directory directly.
 */
export interface HeteroBrainExecTarget {
  /** Human-readable name/hostname of the Hand device, when known. */
  deviceName?: string;
  /** Gateway device ID of the Hand machine (present when `mode === 'local-system'`). */
  handDeviceId?: string;
  /** Gateway workspace pool of the Hand device (`undefined` for personal devices). */
  handDeviceWorkspaceId?: string;
  /**
   * Opaque ticket bound to this operation and Hand device; forwarded on `lh device exec`
   * so the Hand redeems agent env vars and allowed Vault credentials directly from the server.
   */
  handEnvTicket?: string;
  /** Hand device OS, shell, and known user directories (`homePath`, `desktopPath`, ...). */
  handSystemInfo?: HeteroBrainExecHandSystemInfo;
  /** Resolved working directory on the Hand device. */
  handWorkingDirectory?: string;
  mode: HeteroHandToolsMode;
}

/**
 * Authoritative Hand execution target persisted on `agent_operations.metadata.heteroHand`
 * and read exclusively server-side by `HeteroToolBridge`.
 */
export interface HeteroHandTarget {
  /** Gateway device ID of the Hand machine (when `mode === 'local-system'`). */
  deviceId?: string;
  /** Gateway workspace pool of the Hand device (`undefined` for personal devices). */
  deviceWorkspaceId?: string;
  /** Whether shell commands on the local Hand are fenced by the device sandbox. */
  localSandbox?: boolean;
  localSandboxNetwork?: boolean;
  mode: HeteroHandToolsMode;
  /** Resolved working directory on the Hand device. */
  workingDirectory?: string;
}

export interface HeteroCallerTool {
  description?: string;
  name: string;
  parameters?: Record<string, unknown>;
}

export const isHeteroBuiltinTools = (value: unknown): value is HeteroBuiltinTools =>
  value === 'default' || value === 'none';

export const isHeteroHandToolsMode = (value: unknown): value is HeteroHandToolsMode =>
  value === 'local-system' || value === 'cloud-sandbox' || value === 'none';

const HAND_SYSTEM_INFO_STRING_KEYS = [
  'arch',
  'defaultShell',
  'desktopPath',
  'documentsPath',
  'downloadsPath',
  'homePath',
  'platform',
] as const;

export const isHeteroBrainExecHandSystemInfo = (
  value: unknown,
): value is HeteroBrainExecHandSystemInfo => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  for (const key of HAND_SYSTEM_INFO_STRING_KEYS) {
    if (obj[key] !== undefined && typeof obj[key] !== 'string') return false;
  }
  return true;
};

export const isHeteroBrainExecTarget = (value: unknown): value is HeteroBrainExecTarget => {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (!isHeteroHandToolsMode(obj.mode)) return false;
  if (obj.deviceName !== undefined && typeof obj.deviceName !== 'string') return false;
  if (obj.handDeviceId !== undefined && typeof obj.handDeviceId !== 'string') return false;
  if (obj.handDeviceWorkspaceId !== undefined && typeof obj.handDeviceWorkspaceId !== 'string')
    return false;
  if (obj.handEnvTicket !== undefined && typeof obj.handEnvTicket !== 'string') return false;
  if (obj.handSystemInfo !== undefined && !isHeteroBrainExecHandSystemInfo(obj.handSystemInfo))
    return false;
  if (obj.handWorkingDirectory !== undefined && typeof obj.handWorkingDirectory !== 'string')
    return false;
  return true;
};

export const toHeteroCallerTools = (value: unknown): HeteroCallerTool[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): HeteroCallerTool[] => {
    if (!item || typeof item !== 'object') return [];
    const { description, name, parameters } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name) return [];
    return [
      {
        ...(typeof description === 'string' && { description }),
        name,
        ...(parameters && typeof parameters === 'object' && !Array.isArray(parameters)
          ? { parameters: parameters as Record<string, unknown> }
          : {}),
      },
    ];
  });
};
