import { type LobeToolManifest } from '@lobechat/context-engine';
import { type LobeChatDatabase } from '@lobechat/database';
import type {
  McpElicitationCheckpoint,
  McpElicitationContinuation,
  McpElicitationHost,
} from '@lobechat/mcp-elicitation';
import type { McpElicitationCall, McpElicitationRequest } from '@lobechat/mcp-elicitation/types';
import {
  type AgentShareVisitorContext,
  type CancelVirtualSubAgentResult,
  type ChatToolPayload,
  type ChatTopicBotContext,
  type ClientSecretPayload,
  type ContextReplayExecutionBinding,
  type DeviceUnavailableErrorData,
  type EvalMemoryReference,
  type ExecSubAgentParams,
  type ExecutionPlan,
  type StepActivatedSkill,
  type StepContextTodoItem,
  type UserInterventionConfig,
  type WorkRegistrationIntent,
} from '@lobechat/types';

export interface ToolExecutionMemoryEmbeddingRuntime {
  /** Embedding model id used by the memory search runtime. */
  model: string;
  /** Provider credentials/config supplied by the trusted server caller. */
  payload: ClientSecretPayload;
  /** Model provider used to initialize the embedding runtime. */
  provider: string;
}

export interface ServerSubAgentRunParams {
  /** Target agent id; defaults to the parent agent when omitted. */
  agentId?: string;
  /**
   * Run detached from the parent (`callSubAgent({ runInBackground })`): the
   * placeholder is written with the start receipt as its final tool result, and
   * the child's answer is delivered to the parent as a later message instead of
   * resuming a parked parent. Only set by `callSubAgent`.
   */
  background?: boolean;
  /** Short label shown in the UI (sub-agent thread title). */
  description: string;
  /** Detailed instruction/prompt for the sub-agent run. */
  instruction: string;
  /**
   * Continue this earlier `callSubAgent` sub-agent (its isolation thread id)
   * instead of starting a new one. Only set by `callSubAgent`.
   */
  subAgentId?: string;
  /** Optional per-run timeout in milliseconds. */
  timeout?: number;
}

export interface ServerSubAgentRunResult {
  /**
   * Reason the child failed to start, when `started` is false. Surfaced to the
   * parent agent's tool result so a `callAgent` dispatch failure is diagnosable
   * (e.g. "Agent not found", config/scheduling error) instead of an opaque
   * "failed to start" — see issue #16257.
   */
  error?: string;
  /**
   * Whether the child op was actually forked. `false` means the child failed to
   * start (e.g. the operation row could not be created/scheduled): no completion
   * bridge will ever fire, so the caller must surface an inline tool error
   * instead of parking the parent — otherwise the parent hangs forever.
   */
  started: boolean;
  /**
   * `subAgentId` named a sub-agent that is still running: no child was forked,
   * the instruction was queued for that run's next step instead. The caller
   * returns a receipt rather than parking on a result.
   */
  steered?: boolean;
  /** The spawned child operation id. */
  subOperationId?: string;
  /** The isolation thread holding the sub-agent's full message trace. */
  threadId: string;
  /**
   * The placeholder tool message the child was anchored to. Surfaced back up to
   * the runtime so the `pauseForTools` chunk can carry `toolMessageIds` — that is
   * what makes the client refetch and actually put this row in its store, which
   * in turn is what lets live sub-agent progress patch onto it while the parent
   * is parked.
   */
  toolMessageId?: string;
}

/**
 * Server-side sub-agent runner injected per tool call by the agent runtime.
 *
 * Unlike the client runner (which blocks until the sub-agent finishes), the
 * server runner only kicks off the child operation asynchronously: it creates
 * the pending placeholder tool message that anchors the isolation thread, forks
 * the child op, and returns immediately. The real result is delivered later by
 * the completion bridge, which backfills the placeholder and resumes the parent.
 */
export interface ServerSubAgentRunner {
  /**
   * Stop a running `callSubAgent` sub-agent this run's agent dispatched in the
   * same topic (`cancelSubAgent`). Absent when the runtime cannot cancel.
   */
  cancel?: (params: { subAgentId: string }) => Promise<CancelVirtualSubAgentResult>;
  run: (params: ServerSubAgentRunParams) => Promise<ServerSubAgentRunResult>;
}

export interface ServerAgentMemberRunItem {
  /** Target group member agent id. */
  agentId: string;
  /** Optional supervisor instruction to guide the member's response. */
  instruction?: string;
}

export interface ServerAgentMemberRunParams {
  /** Disable tools for the members (used by broadcast — members only voice opinions). */
  disableTools?: boolean;
  /** Members to run under the current group-management tool call. */
  members: ServerAgentMemberRunItem[];
  /**
   * Execution mode:
   * - `in_group`: member runs in the shared group session (non-isolated); its
   *   turns land directly in the group conversation. Used by speak/broadcast/delegate.
   * - `isolated`: member runs in its own isolation thread. Used by
   *   executeAgentTask(s).
   */
  mode: 'in_group' | 'isolated';
  /**
   * Whether, once all members complete, the parked supervisor op should
   * `resume` (re-enter the supervisor LLM) or `finish` (end the orchestration
   * without another supervisor turn — for `skipCallSupervisor` / delegate).
   */
  onComplete: 'resume' | 'finish';
  /** Per-member execution timeout (ms), applied to isolated tasks. */
  timeout?: number;
}

export interface ServerAgentMemberRunResult {
  /**
   * Per-member start failure reasons, parallel to the members that failed to
   * fork. Surfaced to the supervisor's tool result so a speak/broadcast/
   * delegate/executeAgentTask dispatch failure is diagnosable (e.g. "The model
   * provider returned an empty completion.") instead of an opaque "failed to
   * start" — mirrors `ServerSubAgentRunResult.error` (issue #16257).
   */
  errors?: string[];
  /**
   * Whether at least one member op was forked. `false` means every member
   * failed to start — no completion bridge will fire, so the caller must
   * surface an inline tool error instead of parking the parent.
   */
  started: boolean;
  /** Number of member ops successfully forked. */
  startedCount: number;
}

/**
 * Server-side "call agent member" runner injected per tool call by the agent
 * runtime for group orchestration. Distinct from {@link ServerSubAgentRunner}:
 * a sub-agent is an isolated child run, whereas a group member can run inside
 * the shared group session. The runner creates the per-member anchor messages
 * under the group tool call, forks the member op(s), and returns immediately;
 * the K=N member barrier backfills the group tool message and resumes/finishes
 * the parked supervisor once all members complete.
 */
export interface ServerAgentMemberRunner {
  run: (params: ServerAgentMemberRunParams) => Promise<ServerAgentMemberRunResult>;
}

/** What the run already has on the active device, built from its state. */
export interface RunAgentFiles {
  /** The device the record below describes; discovery on another device starts over. */
  deviceId?: string;
  /**
   * Skill ids the agent has turned off (`project:<name>` for a filesystem
   * skill), so a discovered skill the user disabled is never offered.
   */
  disabledSkillIds?: string[];
  instructionPaths: string[];
  /** The bound working directory, its scanned parents, and every directory walked mid-run. */
  knownDirs: string[];
  /** Every skill name in the run's pool, so a discovered skill never shadows one. */
  skillNames: string[];
}

/** What an MCP call needs to go on once the user has answered. */
export interface McpQuestion {
  checkpoint: McpElicitationCheckpoint;
  /** Fingerprint of the connection. The answer only goes to the same one. */
  connectionBinding: string;
  deadline: number;
  requests: Record<string, McpElicitationRequest>;
}

export interface McpInteraction {
  /** Answers a server that asks while its own call is still open. */
  host: (deadline: number) => McpElicitationHost;
  /** Runs `work`, a call on a device, and shows what its server asks meanwhile. */
  onDevice: <T>(
    call: Pick<McpElicitationCall, 'deadline' | 'identity' | 'workspaceId'>,
    work: () => Promise<T>,
  ) => Promise<T>;
  /** The call ended with a question. It is made again with the answer. */
  suspend: (question: McpQuestion) => void;
}

export interface ToolExecutionContext {
  abortSignal?: AbortSignal;
  /**
   * Whether the calling client renders structured recovery cards for failed
   * image-generation tool results (`image_tool_error_card` stream feature).
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * Skills activated so far in the conversation (activateSkill /
   * activateTools tool results), extracted by the runtime executors from the
   * operation's message history — the server-side equivalent of the client
   * transport's stepContext. The skills runtime uses this to resolve skill
   * archives for `execScript` (device `prepareSkillDirectory` + sandbox
   * `skillZipUrls`); the raw LLM args never carry it.
   */
  activatedSkills?: StepActivatedSkill[];
  /** Target device ID for device proxy tool calls */
  activeDeviceId?: string;
  /**
   * Principal pool `activeDeviceId` lives in. `personal` when a workspace run
   * was routed to the caller's own device via a per-user `local` override —
   * `resolveRunWorkspaceId` then addresses gateway calls through the personal
   * `(userId, deviceId)` pool instead of the `workspace:<id>` pool, where that
   * device has no connection. Absent on runs without a run-start device (a
   * mid-run activation always picks from the workspace pool).
   */
  activeDeviceScope?: 'personal' | 'workspace';
  /**
   * Agent files the run already has on the active device: the start-of-run
   * scan plus every mid-run discovery. File tools compare against it before
   * asking the device for a directory's `AGENTS.md` and skills.
   */
  agentFiles?: RunAgentFiles;
  /** Agent ID executing the tool call */
  agentId?: string;
  /**
   * Server-side "call agent member" runner, injected per tool call by the agent
   * runtime for group orchestration. The `builtin-group-management` server tool
   * calls `agentMember.run(...)` to fork member op(s) and returns a `deferred`
   * result; the member barrier backfills + resumes/finishes the parked supervisor.
   */
  agentMember?: ServerAgentMemberRunner;
  /**
   * Shared-agent visitor marker, forwarded from
   * `RuntimeExecutorContext.agentShareVisitor` (see
   * `modules/AgentRuntime/context.ts`). Present ONLY for a share-visitor run.
   * `BuiltinToolsExecutor.execute` re-checks every builtin dispatch against
   * `isShareBlockedBuiltinDispatch` with these permissions — the unbypassable
   * counterpart of the assembly-time tool-set trim, which only shapes what the
   * model is OFFERED, not what the executor will run. That gate is strictly
   * wider than a plain data-tool check: master default-deny allowlist, the
   * owner's `toolGrants` picker, and humanIntervention policy, and it
   * internally delegates to `isShareBlockedDataToolCall` for the per-API
   * data-tool rules.
   *
   * Tool runtimes that trigger their own billed work (e.g. image generation)
   * project it with `toAgentShareVisitorIds` into a `spendOrigin` payload so
   * the resulting spend log is attributed to the shared agent, exactly like the
   * LLM path. Only those ids may be projected; never forward this object as a
   * whole, since its permission fields have no place in billing metadata.
   */
  agentShareVisitor?: AgentShareVisitorContext;
  /**
   * Visibility of the agent executing this tool call. Resolved once per tool
   * call in the runtime executor. Tool runtimes that persist agent side-effects
   * (documents, tasks, etc.) forward this so private-agent output inherits
   * private visibility and public-agent reads are gated away from private data
   * — mirroring the `assertAgentVisibilityCompat` invariant on tasks.
   * `null` when the agent is missing or not visible to the caller.
   */
  agentVisibility?: 'private' | 'public' | null;
  /**
   * A private agent runs as its owner for a colleague who asked it in a Channel. Shell commands
   * then get none of the owner's sign-ins (`lh`, `lark-cli`), which reach their whole account.
   */
  answersSomeoneElse?: boolean;
  /**
   * The assistant message that carries this tool call (the runtime's
   * `payload.parentMessageId`). Distinct from `messageId`, which is the source
   * *user* message. Tools that need to anchor back to the exact tool-call turn
   * (e.g. createTask recording its `context.origin`) must use this, not
   * `messageId`.
   */
  assistantMessageId?: string;
  /**
   * See `RuntimeExecutorContext.billingAgentId`. Tool runtimes that trigger
   * their own billed work stamp it on `spendOrigin.billingAgentId`.
   */
  billingAgentId?: string;
  /**
   * Who started this run from an IM conversation (`state.principal.actor.bot`): the platform
   * sender of the message the run answers and whether they are the bot's owner. Built per inbound
   * message by the bot / messenger routers, so it names the current speaker, not whoever opened
   * the topic. Absent outside bot conversations.
   */
  botContext?: ChatTopicBotContext;
  /** Originating request IP propagated through the operation metadata. */
  clientIp?: string;
  /**
   * Todo items as of this tool call, reconstructed from the operation's message
   * history by the runtime executors — the tool-execution counterpart of what
   * `serverCallLlmContextBuilder` feeds the prompt. The lobe-agent runtime needs
   * it because its own store (the topic's plan document) only exists after
   * `createPlan`, so an agent that only ever calls `createTodos` would otherwise
   * read back an empty list on every subsequent call.
   */
  currentTodos?: StepContextTodoItem[];
  /**
   * Whether the run's execution plan is device-capable (`device` or
   * `device-unrouted`) — derived from `state.plan.execution` by the
   * runtime executors. Device-only skills gate listing/activation/loading on
   * this consistently, so a `device-unrouted` run can activate them before the
   * model routes a device; actual command execution stays gated at the device
   * tool layer. Undefined when the caller carries no execution plan (device
   * gates then fall back to `activeDeviceId`).
   */
  deviceCapable?: boolean;
  /** Current page document ID for page-scoped conversations */
  documentId?: string | null;
  /**
   * When scope is 'agent_builder', the ID of the agent being edited. Kept
   * separate from agentId so message ownership and queryUiMessages remain
   * bound to the builder builtin; only AgentBuilder tool methods read this.
   */
  editingAgentId?: string;
  /**
   * When scope is 'group_agent_builder', the ID of the group being edited. Kept
   * separate from `groupId` so the builder's own conversation is not treated as
   * a group chat turn; only GroupAgentBuilder tool methods read this.
   */
  editingGroupId?: string;
  /**
   * Tool ids offered to the model in this run (operation tool set plus step activations). Lets a
   * runtime name a follow-up tool in its result only when the model can actually call it.
   */
  enabledToolIds?: string[];
  /**
   * Optional server-owned embedding runtime for memory search.
   *
   * Use when the acting user is synthetic and should not read user key vaults.
   */
  /** Server-authored isolated Memory scope of an eval trial. Never a tool argument. */
  evalMemory?: EvalMemoryReference;
  /**
   * Legacy agent invocation callback forwarded from RuntimeExecutorContext.
   * Kept for tool runtimes that still dispatch through exec_sub_agent style
   * flows; `lobe-agent.callSubAgent` uses the per-call `subAgent` runner below.
   */
  execSubAgent?: (params: ExecSubAgentParams) => Promise<unknown>;
  /**
   * The persisted execution binding this run started under
   * (`state.binding.executionBinding`). Dispatch compares it with the current
   * binding to refuse calls only after a real mid-run device/target change.
   */
  executionBinding?: ContextReplayExecutionBinding;
  /**
   * The run's resolved execution plan. Lets a runtime explain a gate the plan
   * imposes (e.g. a device-locked run has no device picker) instead of the
   * gated tool just looking missing.
   */
  executionPlan?: ExecutionPlan;
  /** Per-call execution timeout resolved by the agent runtime. */
  executionTimeoutMs?: number;
  /** Tools the run granted itself beyond the agent's plugins; see `OperationToolSet.grantedToolIds`. */
  grantedToolIds?: string[];
  /** Current group ID for group chat context */
  groupId?: string | null;
  /** Eval trials must run on isolated Memory; set even when the scope is missing. */
  isEval?: boolean;
  /** Bind this dispatch to the same isolated visitor topic as the parent run. */
  isolatedVisitorUserId?: string;
  /** Whether this tool call is executing inside an isolated sub-agent run. */
  isSubAgent?: boolean;
  /**
   * The run resolved to a local device AND the owner asked for the device
   * sandbox (`agencyConfig.localSandbox`). The Local System device-proxy passes
   * it to `runCommand` so the desktop confines the spawned command.
   *
   * Resolved once against the run's effective execution target — never
   * re-derived downstream from the raw flag, which says nothing about where the
   * run actually landed.
   */
  localSandbox?: boolean;
  /**
   * The sandboxed run may reach the package-registry allowlist
   * (`agencyConfig.localSandboxNetwork`). Meaningless without
   * {@link localSandbox}.
   */
  localSandboxNetwork?: boolean;
  mcpContinuation?: McpElicitationContinuation;
  /**
   * Set when the caller keeps a waiting MCP call itself. Nothing about the
   * question is then written to the tool message or the interventions.
   */
  mcpInteraction?: McpInteraction;
  memoryEffort?: string;
  memoryEmbeddingRuntime?: ToolExecutionMemoryEmbeddingRuntime;
  /** Memory tool permission from agent chat config */
  memoryToolPermission?: 'read-only' | 'read-write';
  /** Source user message ID used by Agent Signal procedure suppression. */
  messageId?: string;
  /**
   * Model driving this run (`state.modelRuntimeConfig.model`). Device commands
   * export it as `LOBEHUB_MODEL`.
   */
  model?: string;
  /**
   * Sink for what a tool runtime charged the payer for this call, in USD (a metered upstream
   * search or crawl). The builtin executor installs it before the runtime call and sums the
   * charges onto {@link ToolExecutionResult.cost}, so the run records the call's real cost.
   */
  onToolCharge?: (amount: number) => void;
  /**
   * Sink for a Work-registration intent produced as a side-effect inside a tool
   * runtime (e.g. the agentDocuments runtime, whose registration is decoupled
   * from the returned tool result). The builtin executor installs this collector
   * before dispatching the runtime call and hoists whatever intent the runtime
   * emits onto {@link ToolExecutionResult.workRegistration}, so it reaches
   * `callTool` / `callToolsBatch` and the Work version is inserted ONCE with cost
   * — the same one-shot path task/skill tools use directly on the result.
   */
  onWorkRegistration?: (intent: WorkRegistrationIntent) => void;
  /** Agent runtime operation ID for structured tool outcome identity. */
  operationId?: string;
  /** Project the run belongs to; scopes project knowledge and created tasks. */
  projectId?: string;
  /**
   * Filesystem skills (name + absolute SKILL.md path) discovered on the
   * execution device. Used by the Skills runtime to load them on demand via the
   * device gateway. Derived from the operation's skill set.
   */
  projectSkills?: {
    description?: string;
    location: string;
    name: string;
    source?: 'device' | 'project';
  }[];
  /**
   * Provider of {@link model} (`state.modelRuntimeConfig.provider`). Device
   * commands export it as `LOBEHUB_PROVIDER`.
   */
  provider?: string;
  /** Root AI runtime operation ID used to aggregate artifacts produced by one run. */
  rootOperationId?: string;
  /**
   * Identifiers of the skills in this operation's pool. A library skill is
   * opt-in per agent, and the pool is where a turn's selection or a share's
   * grant opted one in without it being turned on in the agent's own config.
   */
  runSkillIds?: string[];
  /** Conversation scope captured when the operation was created */
  scope?: string | null;
  /** Server database for LobeHub Skills execution */
  serverDB?: LobeChatDatabase;
  /** Skip low-level result truncation so the AgentRuntime boundary can archive full content first. */
  skipResultTruncation?: boolean;
  /**
   * Server-side sub-agent runner, injected per tool call by the agent runtime
   * (closes over the current tool payload + parent message). The `callSubAgent`
   * server tool calls `subAgent.run(...)` to fork a child op and returns a
   * `deferred` result; the completion bridge backfills + resumes the parent.
   */
  subAgent?: ServerSubAgentRunner;
  /** Task ID when executing within the Task system */
  taskId?: string;
  /** Current thread ID for thread-scoped conversations */
  threadId?: string | null;
  /**
   * Todo-mutating calls made right before this one with no other tool call in
   * between, counted by the runtime executors. The lobe-agent todo APIs pause
   * once it reaches their limit.
   */
  todoCallStreak?: number;
  /** Stable LLM tool call ID for structured tool outcome identity. */
  toolCallId?: string;
  toolManifestMap: Record<string, LobeToolManifest>;
  /** Source tool result message ID, when it already exists. */
  toolMessageId?: string;
  /**
   * Maximum length for tool execution result content (in characters)
   * @default 6000
   */
  toolResultMaxLength?: number;
  /** Topic ID for sandbox session management */
  topicId?: string;
  userId?: string;
  /**
   * The run's approval policy, as the runtime gate read it for this call. A
   * tool whose effect is itself a grant (`authorizeDeviceCredential`) reads it
   * to tell a call the policy let through from one a person approved. Absent
   * outside an agent run, which such a tool must treat as "ask a person".
   */
  userInterventionConfig?: UserInterventionConfig;
  /**
   * Device-bound working directory resolved when the operation was created
   * (`resolveDeviceWorkingDirectory`: topic override > workingDirByDevice >
   * device default). Injected by device-proxy runtimes as the tool call's
   * cwd/scope so commands and file ops land in the bound directory instead of
   * the daemon's `process.cwd()` (= `/` for a Finder/Dock-launched app).
   *
   * NOT the conversation `scope` above — that is the operation's thread/group
   * scope and is unrelated to the filesystem working directory.
   */
  workingDirectory?: string;
  /**
   * Workspace ID that scopes ownership for any model/service the runtime
   * instantiates. When unset the runtime falls back to personal mode
   * (`workspace_id IS NULL`). Threaded from the chat/task router through
   * `state.origin.workspaceId` so tool side-effects (createBrief, pinTask,
   * etc.) land in the same workspace the request originated from.
   */
  workspaceId?: string;
}

export interface ToolExecutionResult {
  content: string;
  /**
   * What this call charged its payer, in USD, for a tool billed per use. Recorded as the
   * call's cost in the run; in-memory only, like {@link ToolExecutionResult.workRegistration}.
   */
  cost?: number;
  /**
   * When true, the result is delivered out-of-band later (e.g. an async
   * sub-agent). The agent runtime parks the operation instead of writing a
   * tool_result. Mirrors the client-tool pause path.
   */
  deferred?: boolean;
  /**
   * Wall time the tool took on the DEVICE, by the device's own clock, when the
   * call was dispatched to one. Paired with the server-observed
   * `executionTime`, the difference is pure dispatch overhead — the number that
   * decides whether moving the agent loop onto the device is worth it.
   */
  deviceExecutionTime?: number;
  error?: any;
  /** Structured unavailable-device context preserved through the runtime error envelope. */
  errorData?: DeviceUnavailableErrorData;
  state?: Record<string, any>;
  /**
   * Whether to stop the agent loop after this tool result instead of scheduling
   * a follow-up LLM step.
   */
  stop?: boolean;
  success: boolean;
  /**
   * The tool message this call already created for itself; the agent runtime
   * writes the result into that row instead of creating a second one.
   */
  toolMessageId?: string;
  /**
   * Transient Work-registration intent produced by the executor and consumed by
   * the agent runtime (`callTool` / `callToolsBatch`) once the tool call's
   * cumulative cost is known, so the Work version is inserted ONCE with its
   * cost. In-memory only: it rides through the in-process executor→runtime
   * boundary and is deliberately NOT persisted with the tool message (which
   * stores only `content` / `state` / `error`) nor length-truncated (unlike
   * `content`), so skill identity in the untruncated payload survives.
   */
  workRegistration?: WorkRegistrationIntent;
}

export interface ToolExecutionResultResponse extends ToolExecutionResult {
  executionTime: number;
}

export interface IToolExecutor {
  execute: (
    payload: ChatToolPayload,
    context: ToolExecutionContext,
  ) => Promise<ToolExecutionResult>;
}
