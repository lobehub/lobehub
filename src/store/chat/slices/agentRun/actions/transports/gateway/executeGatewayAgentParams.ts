import type {
  ChatTopicMetadata,
  ComposerUserMessage,
  ConversationContext,
  ExecAgentClientIds,
  ExecAgentResult,
  MessageMetadata,
  RuntimeMentionedAgent,
} from '@lobechat/types';

import type {
  ClientOperationSnapshot,
  ResumeApprovalParam,
  ResumeToolResultParam,
} from '@/services/aiAgent';

/** Parameters of `executeGatewayAgent`. */
export interface ExecuteGatewayAgentParams {
  browserSubmittedAt?: number;
  /**
   * Client-minted ids for the rows this run creates (fresh sends only), honoured
   * verbatim so optimistic rows keep their ids — see `ExecAgentClientIds`.
   */
  clientIds?: ExecAgentClientIds;
  /** Diagnostic snapshot of the conversation's server runs, see `ExecAgentTaskParams`. */
  clientOperations?: ClientOperationSnapshot[];
  /** Agent/runtime context used to execute the server operation. */
  context: ConversationContext;
  /** A registered, account-owned CLI target. No execution profile comes from this client. */
  externalDeviceId?: string;
  /** File IDs of already-uploaded attachments to attach to the new user message */
  fileIds?: string[];
  /** Captured before asynchronous send preparation or a transport handoff. */
  historyPrecondition?: { historyRev?: number };
  /**
   * Agents the user @-mentioned in this message (multi-mention). Forwarded to
   * the server so the supervisor run enables the callAgent tool and injects the
   * mentioned-agents delegation context — mirrors the client runtime's
   * `initialContext.mentionedAgents` + injected callAgent manifest. Without
   * this the gateway supervisor never sees the mention and answers itself
   * instead of delegating.
   */
  mentionedAgents?: RuntimeMentionedAgent[];
  message: string;
  /**
   * Conversation context that owns the rendered messages. Defaults to the
   * execution context. Sub-agent calls keep this on the parent conversation
   * while executing with the target agent from `context`.
   */
  messageContext?: ConversationContext;
  /** Request metadata carried from the originating user message. */
  metadata?: Pick<MessageMetadata, 'steer' | 'trigger'>;
  /** New-topic cwd for a send without an optimistic row (an isolated handoff topic). */
  newTopicMetadata?: ChatTopicMetadata;
  /**
   * Model the topic this run creates pins instead of the agent's (see
   * `pendingNewTopicModel`). Ignored when the run continues an existing topic.
   */
  newTopicModel?: { model: string; provider: string };
  /** Called when the gateway session completes (agent finished running) */
  onComplete?: () => void;
  /** Called as soon as phase-1 returns with a persisted user message. */
  onMessageAccepted?: () => void;
  /** Called once the start request is sent: a Stop can no longer take the turn back. */
  onStartRequestSent?: () => void;
  /** Called when a new topic is persisted, before UI hydration and stream setup. */
  onTopicCreated?: (topicId: string) => void | Promise<void>;
  /** Temporary sidebar topic inserted by sendMessage before the server creates the real topic. */
  optimisticTopic?: { id: string; metadata?: ChatTopicMetadata; title: string };
  /** Parent message ID for regeneration/continue (skip user message creation, branch from this message) */
  parentMessageId?: string;
  /**
   * Caller-owned operation that should be completed once the gateway side
   * has finished phase-1 init (network round-trip + child
   * `execServerAgentRuntime` op started). Lets the caller keep its own
   * loading state running through `execAgentTask` without any gap before
   * the child op takes over. The relationship is also recorded as
   * parent/child lineage on the new op.
   */
  parentOperationId?: string;
  /**
   * Operation already created by the generic intervention claim+dispatch
   * endpoint. The client adopts it here so streaming setup stays identical
   * without issuing a second legacy resume request.
   */
  precreatedResult?: ExecAgentResult;
  /** Directory, else project, a project "+" staged the NEW topic in (read before adopt clears it). */
  projectId?: string;
  projectWorkingDirectoryId?: string;
  /** Server operation whose visible output ended before this fresh turn. */
  replacesOperationId?: string;
  /**
   * Resume a paused op waiting on `human_approve_required`. Forwarded to
   * `aiAgentService.execAgentTask` so the new server-side op knows to apply
   * the user's decision to the target tool message instead of starting from
   * a fresh user prompt.
   */
  resumeApproval?: ResumeApprovalParam;
  /**
   * Batch form of `resumeApproval` — every decision made in one "approve all"
   * action. Forwarded so the server resolves the whole pending batch in a
   * single op instead of one op (and one LLM continuation) per tool.
   */
  resumeApprovals?: ResumeApprovalParam[];
  /**
   * Resume a paused op waiting on a human-intervention tool (e.g. lobe-agent
   * `askUserQuestion`). Forwarded to `aiAgentService.execAgentTask` so the new
   * server-side op writes the human answer as the tool result and resumes from
   * `phase: 'tool_result'` WITHOUT re-executing the tool.
   */
  resumeToolResult?: ResumeToolResultParam;
  /** Skills the user selected in this message; forwarded as `selectedSkillIds`. */
  selectedSkillIds?: string[];
  /**
   * Tool identifiers the user @-mentioned in this message. Forwarded to the
   * server as `selectedToolIds` so the server runtime enables them for this
   * run (mirrors the client runtime's mention → callable-tool wiring). Lets a
   * user invoke a tool that isn't pinned to the agent (e.g. a custom MCP
   * connector picked from the @ list).
   */
  selectedToolIds?: string[];
  /**
   * Temporary message IDs created during the initial sendMessage phase.
   * These are associated with the new gateway operation so the UI doesn't
   * show a blank loading state while waiting for the first `step_start`
   * event to call `replaceMessages` with the server's real message IDs.
   */
  tempMessageIds?: string[];
  /**
   * The composer-authored part of the new user message (rich text, attached
   * content). The server persists the row on this path, so whatever is left
   * out here vanishes once its row replaces the optimistic one.
   */
  userMessage?: ComposerUserMessage;
}
