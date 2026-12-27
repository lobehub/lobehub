/* eslint-disable perfectionist/sort-interfaces */
import type {
  AgentBuilderContext,
  AgentContextDocument,
  AgentDocumentChangesByMessage,
  AgentGroupConfig,
  AgentManagementContext,
  BotPlatformContext,
  DiscordContext,
  DocumentReferenceItem,
  EvalContext,
  FileContent,
  GroupAgentBuilderContext,
  KnowledgeBaseInfo,
  LoadPrivateSkillContents,
  LobeToolManifest,
  PlanTodoConfig,
  ProjectInstructionFile,
  RevokedDocumentReads,
  SandboxChangesByMessage,
  SkillChangesByMessage,
  SkillMeta,
  ToolDiscoveryConfig,
  TopicReferenceItem,
  UserMemoryData,
  WorkspaceContext,
} from '@lobechat/context-engine';
import type { AgentIdentityContext } from '@lobechat/prompts';
import type {
  AgentAccountContext,
  ContextReplayInput,
  ExpertiseContextSnapshot,
  RuntimeAdditionalContextFragment,
  RuntimeInitialContext,
  UIChatMessage,
} from '@lobechat/types';

/**
 * Model capability checker functions for server-side
 */
export interface ServerModelCapabilities {
  /** Check if audio input is supported */
  isCanUseAudio?: (model: string, provider: string) => boolean;
  /** Check if function calling is supported */
  isCanUseFC?: (model: string, provider: string) => boolean;
  /** Check if video is supported */
  isCanUseVideo?: (model: string, provider: string) => boolean;
  /** Check if vision is supported */
  isCanUseVision?: (model: string, provider: string) => boolean;
}

/**
 * Knowledge configuration for server context engineering
 */
export interface ServerKnowledgeConfig {
  /** File contents to inject */
  fileContents?: FileContent[];
  /** Knowledge base metadata to inject */
  knowledgeBases?: KnowledgeBaseInfo[];
}

/**
 * Tools configuration for server context engineering
 */
export interface ServerToolsConfig {
  /** Tool identifiers that must be removed from historical tool calls in this runtime scope */
  disabledToolIdentifiers?: string[];
  /** Tool manifests with systemRole and API definitions */
  manifests?: LobeToolManifest[];
  /** Enabled tool IDs (kept for compatibility) */
  tools?: string[];
}

/**
 * User memory configuration for server context engineering
 */
export interface ServerUserMemoryConfig {
  /** When the memories were fetched */
  fetchedAt?: number;
  /** User memories data */
  memories?: UserMemoryData;
}

/**
 * Server-side messages engine parameters
 *
 * Unlike frontend, backend receives all data as parameters
 * instead of fetching from stores
 */
export interface ServerMessagesEngineParams {
  contextReplay?: ContextReplayInput;
  /** Agent-materialized presentation contexts for this LLM call */
  additionalContexts?: readonly RuntimeAdditionalContextFragment[];
  /** Additional variable values to merge with defaults (e.g. device paths) */
  additionalVariables?: Record<string, string>;
  /**
   * Attachments sent as a preview plus file id because the request's attachment
   * budget is spent (planned by `shouldCompress`).
   */
  attachmentPreviewFileIds?: string[];
  /** Agent documents to inject into context based on load rules and positions */
  agentDocuments?: AgentContextDocument[];
  /** Agent-document change notes keyed by the user message each belongs to */
  agentDocumentChanges?: AgentDocumentChangesByMessage;
  /** Reads the instructions of private skills the conversation activated */
  loadPrivateSkillContents?: LoadPrivateSkillContents;
  /** Documents deleted or disabled since earlier turns read them, per reading agent */
  revokedDocumentReads?: RevokedDocumentReads[];
  /** Immutable expertise captured when the operation started. */
  expertise?: ExpertiseContextSnapshot;
  /** Whether to inject the operation expertise snapshot. */
  enableExpertise?: boolean;
  enableMcpAppContext?: boolean;
  /** User's timezone for time-related variables (e.g. 'Asia/Shanghai') */
  userTimezone?: string;
  // ========== Extended contexts ==========
  /** Agent Builder context (optional, for editing agents) */
  agentBuilderContext?: AgentBuilderContext;
  /** Agent identity context for bot/group-originated runs */
  agentGroup?: AgentGroupConfig;
  /** Agent Management context (optional, available models and plugins) */
  agentManagementContext?: AgentManagementContext;
  /** Group Agent Builder context (optional, for editing the current group) */
  groupAgentBuilderContext?: GroupAgentBuilderContext;
  // ========== Capability injection ==========
  /** Model capability checkers */
  capabilities?: ServerModelCapabilities;
  /** Bot platform context for injecting platform capabilities (e.g. markdown support) */
  botPlatformContext?: BotPlatformContext;
  inlineVisuals?: boolean;
  /** App origin + workspace slug so the model writes links that resolve to the right scope */
  workspaceContext?: WorkspaceContext;
  /** Discord context for injecting channel/guild info */
  discordContext?: DiscordContext;
  // ========== Eval context ==========
  /** Eval context for injecting environment prompts into system message */
  /** Borrowed-connector attribution, injected into the system message. */
  connectorOwnershipNote?: string;
  evalContext?: EvalContext;
  /** A project's root instruction files, injected into the system message. */
  projectInstructions?: ProjectInstructionFile[];
  runtimePrompt?: 'none';

  // ========== Agent configuration ==========
  /**
   * Whether the agent runs in agent mode. When explicitly `false` (chat mode)
   * the engine force-disables skills and agent-document injectors. Undefined /
   * true → agent mode.
   */
  enableAgentMode?: boolean;

  /** Whether to enable history message count limit */
  enableHistoryCount?: boolean;

  /**
   * Whether stale tool results are replaced with short placeholders in the
   * model context. Undefined / true → trimming enabled (default).
   */
  enableStaleToolResultTrim?: boolean;

  /** Force finish flag: when true, injects summary prompt for max-steps completion */
  forceFinish?: boolean;

  /** Function to format history summary */
  formatHistorySummary?: (summary: string) => string;
  /** History message count limit */
  historyCount?: number;
  /** History summary content */
  historySummary?: string;
  /** Input template */
  inputTemplate?: string;
  /** Initial runtime context captured at operation start */
  initialContext?: RuntimeInitialContext;
  // ========== Knowledge ==========
  /** Knowledge configuration */
  knowledge?: ServerKnowledgeConfig;
  // ========== Required parameters ==========
  /** Original message list */
  messages: UIChatMessage[];

  /** Model ID */
  model: string;
  /** Human-friendly model name, e.g. `Fable 5`. Omit when unknown. */
  modelDisplayName?: string;
  /** Model knowledge cutoff date, e.g. `2024-06`. Omit when unknown. */
  modelKnowledgeCutoff?: string;

  /** Plan document TODO state used when conversation messages contain no TODO state */
  planTodo?: PlanTodoConfig;

  /** Provider ID */
  provider: string;

  /** System role */
  systemRole?: string;

  /** The agent's identity (personal name + role title) for self-introduction */
  agentIdentity?: AgentIdentityContext;
  /**
   * The agent's own accounts and inbox, gathered fresh this step. Injected as
   * first-class identity state so the model knows its addresses and what
   * arrived without a resident mailbox tool.
   */
  agentAccountContext?: AgentAccountContext;

  // ========== Skills ==========
  /** Skill-index change notes keyed by the user message each belongs to */
  skillChanges?: SkillChangesByMessage;
  /** Cloud-sandbox change notes keyed by the user message each belongs to */
  sandboxChanges?: SandboxChangesByMessage;
  /** Skills configuration for <available_skills> injection */
  skillsConfig?: { enabledSkills?: SkillMeta[] };
  /** Tool discovery configuration for <available_tools> injection */
  toolDiscoveryConfig?: ToolDiscoveryConfig;
  // ========== Tools ==========
  /** Tools configuration */
  toolsConfig?: ServerToolsConfig;
  // ========== Topic References ==========
  /** Topic reference summaries to inject into last user message */
  topicReferences?: TopicReferenceItem[];
  // ========== Document References ==========
  /** Agent documents referenced via `<refer_document>`, injected into last user message */
  documentReferences?: DocumentReferenceItem[];
  // ========== User memory ==========
  /** User memory configuration */
  userMemory?: ServerUserMemoryConfig;
}

// Re-export types for convenience

export {
  type AgentBuilderContext,
  type AgentContextDocument,
  type AgentManagementContext,
  type BotPlatformContext,
  type DiscordContext,
  type EvalContext,
  type FileContent,
  type KnowledgeBaseInfo,
  type TopicReferenceItem,
  type UserMemoryData,
} from '@lobechat/context-engine';
