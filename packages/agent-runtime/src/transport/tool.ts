import type {
  ChatToolPayload,
  RuntimeStepContext,
  StepContextTodoItem,
  WorkRegistrationIntent,
} from '@lobechat/types';

import type { AgentState } from '../types';
import type { RuntimeRetryKind } from '../utils';

/** Neutral mirror of the server `ToolExecutionResultResponse`. */
export interface ToolRunResult {
  content: string;
  /**
   * What this call charged its payer, in USD, for a tool billed per use (a metered upstream
   * search or crawl). When set it is the tool cost recorded in the run, in place of
   * {@link ToolTransport.getCost}.
   */
  cost?: number;
  /** Server tool paused (client/device dispatch) — result arrives later. */
  deferred?: boolean;
  /**
   * Wall time the tool took on the DEVICE, by the device's own clock, when the
   * call was dispatched to one. Paired with the server-observed
   * `executionTime`, the difference is pure dispatch overhead — the number that
   * decides whether moving the agent loop onto the device is worth it.
   */
  deviceExecutionTime?: number;
  error?: unknown;
  executionTime?: number;
  state?: Record<string, any>;
  /** Tool result requests the current runtime flow to stop. */
  stop?: boolean;
  success: boolean;
  /**
   * The tool message the tool already created for this call (e.g. a background
   * sub-agent's placeholder). Transports lift it onto
   * {@link ToolRunExecution.toolMessageId} so the result lands in that row.
   */
  toolMessageId?: string;
  /**
   * Work-registration intent produced by the tool execution (task / skill /
   * document identity). The executor forwards it to
   * {@link ToolTransport.registerWork} once cumulative cost is known.
   */
  workRegistration?: WorkRegistrationIntent;
}

export interface ToolForwardingRequest {
  data: Pick<ChatToolPayload, 'apiName' | 'identifier'> & { args: Record<string, unknown> };
  metadata: {
    /**
     * The eval attempt this call belongs to. One attempt is one case run (or
     * one pass@k thread of it) including every sub-agent it forks, so a mock
     * keys its session on this, not on `operationId`, which changes per
     * sub-agent.
     */
    attemptId?: string;
    caseId?: string;
    callIndex: number;
    operationId: string;
    stepIndex: number;
  };
  type: 'toolCall';
}

export type ToolForwardingResponse =
  { data: ToolRunResult; success: true } | { error?: unknown; success: false };

/**
 * A Work version ready to persist: the executor pairs the tool's registration
 * intent with provenance and the cumulative usage/cost snapshot as of that
 * tool call, so the version is inserted ONCE — no cost-less insert + backfill.
 */
export interface ToolWorkRegistration {
  intent: WorkRegistrationIntent;
  /** Tool message the Work version is anchored to. */
  sourceMessageId?: string;
  sourceToolCallId: string;
  /**
   * Tool/plugin identifier that produced this registration (the tool payload's
   * `identifier`, e.g. 'lobe-task' / 'lobe-agent-documents'). Stamped onto the
   * Work as the creator tool. Skills stamp their own provider DB-side instead.
   */
  sourceToolIdentifier: string;
  /** Fallback `source` for task Works (the API name); skills use their own toolName. */
  sourceToolName: string;
  /** Cumulative usage/cost as of this tool call. */
  state: Pick<AgentState, 'cost' | 'usage'>;
}

export interface ToolRunExecution {
  attempts: number;
  /** Execution was cancelled after the client created its optimistic message. */
  interrupted?: boolean;
  mocked?: boolean;
  result: ToolRunResult;
  /** Server-owned verdict; tools cannot supply this through their result. */
  resultBlocked?: boolean;
  /** The transport already persisted the result into its tool message. */
  resultPersisted?: boolean;
  /** Existing/pre-created tool message owned by the transport. */
  toolMessageId?: string;
}

/**
 * Per-call context the runtime knows at the moment of a tool call. The heavy
 * server context (tool manifest map, sub-agent / group-member runners, DB
 * handle, client-dispatch + result-archival + device-audit) is bound when the
 * adapter is constructed — NOT passed here — so this stays transport-neutral.
 */
export interface ToolRunContext {
  /**
   * Forwarded from `RuntimeOperationContext.abortSignal`. Transports that reach
   * the network (or a device) should thread it into their request so an
   * interrupt actually stops the work, not just stops waiting for it.
   */
  abortSignal?: AbortSignal;
  activatedSkills?: unknown[];
  activeDeviceId?: string;
  agentId?: string;
  /**
   * The assistant message that made the call. Tools identify the call by it, so
   * it stays the same when an approved call resumes from its own row.
   */
  assistantMessageId: string;
  callIndex: number;
  /**
   * Todo items as of this tool call, reconstructed from message history. Tool
   * runtimes that mutate todos need it because their own persistence (the plan
   * document) is optional — see `PlanExecutionRuntime.resolveExistingTodos`.
   */
  currentTodos?: StepContextTodoItem[];
  effectiveManifestMap: Record<string, any>;
  groupId?: string;
  messageId?: string;
  mode: 'batch' | 'single';
  operationId: string;
  /**
   * The message this step continues from: the assistant message, or the call's
   * own row when `skipCreateToolMessage` resumes it. Use `assistantMessageId`
   * to say which message made the call.
   */
  parentMessageId: string;
  parsedArgs: Record<string, unknown>;
  /** Reuse the parent tool message when resuming after intervention. */
  reuseExistingMessage?: boolean;
  state: AgentState;
  stepContext?: RuntimeStepContext;
  stepIndex: number;
  threadId?: string;
  /**
   * Todo-mutating calls made right before this one with no other tool call in
   * between (see `countTrailingTodoCalls`). Todo runtimes use it to stop a model
   * that keeps re-managing its list instead of working.
   */
  todoCallStreak?: number;
  /**
   * Pre-existing tool message the result will be written into (resume /
   * `skipCreateToolMessage` flow) — unset when a new tool message is created
   * after execution.
   */
  toolMessageId?: string;
  toolName: string;
  toolResultMaxLength?: number;
  toolSource?: string;
  topicId?: string;
  workspaceId?: string;
}

/**
 * Executes a single tool call. Server adapter wraps `ToolExecutionService`
 * (absorbing `dispatchClientTool`, result archival, and device audit); the
 * client adapter wraps `internal_invokeDifferentTypePlugin`.
 */
export interface ToolTransport {
  /** Execution-entry control; a returned result settles this call without launching it. */
  beforeToolCall?: (
    call: ChatToolPayload,
    context: ToolRunContext,
  ) => Promise<ToolRunExecution | undefined>;
  /** This runtime can execute tools whose source is the client directly. */
  canRunClientTools?: boolean;
  getCost?: (toolName: string) => number;
  handleError?: (
    call: ChatToolPayload,
    error: unknown,
    context: ToolRunContext,
  ) => Promise<void> | void;
  maxRetries?: number;
  /**
   * Persists a Work version for a tool run that produced a
   * {@link ToolRunResult.workRegistration} intent. Called by the executor
   * AFTER usage accumulation so the registration carries the cumulative cost.
   */
  registerWork?: (registration: ToolWorkRegistration, state: AgentState) => Promise<void>;
  run: (call: ChatToolPayload, context: ToolRunContext) => Promise<ToolRunExecution>;
  shouldRetry?: (kind: RuntimeRetryKind, attempt: number, maxRetries: number) => boolean;
}
