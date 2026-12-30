import {
  type AgentState,
  type RunIdentity,
  type SandboxContextSnapshot,
} from '@lobechat/agent-runtime';
import type { SkillIndexSnapshot } from '@lobechat/context-engine';
import type { AgentDocumentIndexSnapshot } from '@lobechat/context-engine/agent-document';
import {
  type AgentShareVisitorContext,
  type CancelVirtualSubAgentParams,
  type CancelVirtualSubAgentResult,
  type ChatTopicBotContext,
  type ExecSubAgentParams,
  type ExecSubAgentResult,
  type ExecVirtualSubAgentParams,
} from '@lobechat/types';

import { type MessageModel } from '@/database/models/message';
import { type LobeChatDatabase } from '@/database/type';
import type { HookDispatcher } from '@/server/services/agentRuntime/hooks/HookDispatcher';
import type {
  ExecGroupMemberParams,
  ExecGroupMemberResult,
  GroupActionMemberBridgeParams,
} from '@/server/services/agentRuntime/types';
import { type ToolExecutionService } from '@/server/services/toolExecution';

import { type IStreamEventManager } from './types';

export interface RuntimeExecutorContext {
  /**
   * Cancels tool work that is still in flight for this step. Driven by the
   * persisted interruption flag (the step runs in its own invocation, so there
   * is no in-process controller to share with whoever requested the stop).
   */
  abortSignal?: AbortSignal;
  /**
   * Shared-agent visitor marker, read back from
   * `state.principal.actor.shareVisitor`. Present ONLY for a share-visitor run;
   * its presence alone is the signal every per-step consumer keys off. Forwarded
   * into `ToolExecutionContext.agentShareVisitor` so
   * `BuiltinToolsExecutor.execute` can re-check the visitor's grants right
   * before dispatch — see `isShareBlockedBuiltinDispatch`.
   */
  agentShareVisitor?: AgentShareVisitorContext;
  /**
   * Allows call_llm to publish visible_output_end immediately after a no-tool
   * LLM stream_end. Only the default GeneralChatAgent treats no-tool llm_result
   * as a final answer; injected multi-step agents such as GraphAgent can emit
   * tools: [] for an intermediate graph node and continue to another node.
   */
  allowEarlyFinalAnswerVisibleOutputEnd?: boolean;
  /**
   * Agent this run's spend is attributed to: the root agent of the run tree
   * (`resolveRunRootAgentId`), so a sub-agent's calls count toward the agent
   * the user started. Server-derived from the operation state, never from
   * request input; a hosting deployment may cap spend per agent with it.
   */
  billingAgentId?: string;
  /**
   * Receives the agent-document index snapshot a step pinned (the run's first
   * step, or a mid-run compression). `executeStep` writes it into
   * `binding.agentDocumentIndex` of the state it saves, so later steps render
   * the same index and change notes and keep the prompt-cache prefix.
   */
  bindAgentDocumentIndex?: (snapshot: AgentDocumentIndexSnapshot) => void;
  /**
   * Receives the sandbox-context snapshot a step pinned (the run's first step,
   * a mid-run compression, or a fact resolved for the first time).
   * `executeStep` writes it into `binding.sandboxContext` of the state it
   * saves, so later steps render the same cloud-sandbox prompt blocks and keep
   * the prompt-cache prefix.
   */
  bindSandboxContext?: (snapshot: SandboxContextSnapshot) => void;
  /**
   * Receives the skill-index snapshot a step pinned (the run's first step, or
   * a mid-run compression). `executeStep` writes it into `binding.skillIndex`
   * of the state it saves, so later steps render the same `<available_skills>`
   * block and `<skills_changes>` notes and keep the prompt-cache prefix.
   */
  bindSkillIndex?: (snapshot: SkillIndexSnapshot) => void;
  /** The IM sender this run acts for (`principal.actor.bot`); unset for first-party runs. */
  botContext?: ChatTopicBotContext;
  /**
   * Callback to stop a running `lobe-agent.callSubAgent` child dispatched by
   * this run's agent (`lobe-agent.cancelSubAgent`).
   */
  cancelVirtualSubAgent?: (
    params: CancelVirtualSubAgentParams,
  ) => Promise<CancelVirtualSubAgentResult>;
  /**
   * Callback to fork a group member ("call agent member") under a
   * `builtin-group-management` tool call. Injected by AiAgentService; powers the
   * per-tool `agentMember` runner (in-group + isolated members, K=N barrier).
   */
  execGroupMember?: (params: ExecGroupMemberParams) => Promise<ExecGroupMemberResult>;
  /**
   * Callback to run a legacy agent invocation server-side.
   * Injected by AiAgentService so exec_sub_agent / exec_sub_agents executors
   * can dispatch callAgent-triggered runs without a circular import.
   */
  execSubAgent?: (params: ExecSubAgentParams) => Promise<ExecSubAgentResult>;
  /**
   * Callback to fork a `lobe-agent.callSubAgent` virtual child run. Unlike
   * execSubAgent, this path installs the async completion bridge and marks the
   * child operation as a sub-agent.
   */
  execVirtualSubAgent?: (params: ExecVirtualSubAgentParams) => Promise<ExecSubAgentResult>;
  hookDispatcher?: HookDispatcher;
  isInterrupted?: (operationId: string) => Promise<boolean>;
  isolatedVisitorUserId?: string;
  loadAgentState?: (operationId: string) => Promise<AgentState | null>;
  messageModel: MessageModel;
  modelRuntimeConfig?: AgentState['modelRuntimeConfig'];
  /** Check the shared completion barrier after a startup-failure receipt is published. */
  onGroupMemberResult?: (
    params: Pick<
      GroupActionMemberBridgeParams,
      'anchorMessageId' | 'expectedMembers' | 'groupToolMessageId' | 'parentOperationId'
    >,
  ) => Promise<boolean>;
  operationId: string;
  /** Which rows of the topic this run wrote, so it reads its own branch back. */
  run?: RunIdentity;
  /**
   * Register the one-shot deadline for a parked shell command.
   *
   * The wait itself costs nothing — the device reports completion as a late
   * tool result — so something has to fail the run when the device never comes
   * back (closed app, killed process, lost session). One delayed message per
   * command, fired once; never a polling loop.
   *
   * Absent on hosts without a queue: the caller then relies on the gateway's
   * own watchdog deadline.
   */
  scheduleShellExpiry?: (params: {
    delayMs: number;
    operationId: string;
    toolCallId: string;
    toolMessageId: string;
  }) => Promise<void>;
  serverDB: LobeChatDatabase;
  stepIndex: number;
  stream?: boolean;
  streamManager: IStreamEventManager;
  toolExecutionService: ToolExecutionService;
  topicId?: string;
  /**
   * Trace-pipeline sink for context engine input/output. Wired by
   * AgentRuntimeService so the trace recorder can pick CE data up
   * out-of-band, keeping the heavy CE payload (agentDocuments, systemRole, …)
   * out of the `events` array and therefore out of the Redis state pipeline.
   *
   * Context: agent-runtime state blob was hitting Upstash Redis 10MB limit
   * because contextEngine.input (agentDocuments full inline) accounted for
   * ~83% of each step. Routing CE through this callback keeps the heavy
   * payload in trace only, reducing per-step Redis state from ~3.4MB to ~6KB.
   */
  tracingContextEngine?: (input: unknown, output: unknown, metadata?: unknown) => void;
  userId?: string;
  /**
   * Workspace scoping for ownership filters on models/services constructed
   * inside the agent runtime. Threaded down from the originating request
   * (chat/task router) and forwarded to tool executions via
   * `ToolExecutionContext.workspaceId`.
   */
  workspaceId?: string;
}

/** Prompt compilation is read-only and may run before a stream or tool executor exists. */
export type RuntimePromptContext = Omit<
  RuntimeExecutorContext,
  'streamManager' | 'toolExecutionService'
>;
