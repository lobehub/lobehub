import type { LLMParams } from 'model-bank';
import { z } from 'zod';

import type { FileItem } from '../files';
import type { KnowledgeBaseItem } from '../knowledgeBase';
import type { FewShots } from '../llm';
import type { LobeAgentAgencyConfig } from './agencyConfig';
import { AgentChatConfigSchema, type LobeAgentChatConfig } from './chatConfig';
import { type AgentPluginEntry, AgentPluginEntrySchema } from './pluginConfig';
import type { AgentProfile } from './profile';
import type { LobeAgentTTSConfig } from './tts';

/**
 * A single entry in the agent usage ranking (by topic count). `id` is the
 * agentId — the ranking is agent-native (no sessionId).
 */
export interface AgentRankItem {
  avatar: string | null;
  backgroundColor: string | null;
  count: number;
  id: string;
  /** Personal name; resolve the label with `agentDisplayName(item, fallback)`. */
  name: string | null;
  title: string | null;
}

/** An agent whose execution is routed to a specific device — see the device detail page. */
export interface DeviceBoundAgentItem {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  /** Personal name; resolve the label with `agentDisplayName(item, fallback)`. */
  name: string | null;
  title: string | null;
  visibility: 'private' | 'public';
}

/** Who created an agent, for surfaces that name the person to ask about it. */
export interface AgentCreatorInfo {
  avatar: string | null;
  fullName: string | null;
  userId: string;
  username: string | null;
}

/**
 * A fixed public Workspace Agent pinning a device as its run device — listed by
 * the device remove / make-private dialog so the caller can unbind it or see
 * whom to ask.
 */
export interface DeviceFixedAgentBindingItem extends DeviceBoundAgentItem {
  /**
   * Whether the caller may switch it back to member choice: only the agent's
   * creator or the workspace primary owner may write its execution-target
   * policy (the same gate `agent.updateAgentConfig` applies).
   */
  canUnbind: boolean;
  creator: AgentCreatorInfo;
}

/**
 * Whether an agent can accept follow-up messages mid-run:
 * - `'supported'`: accepts live steer right away.
 * - `'unsupported'`: takes no input mid-run; follow-ups wait for the run end
 *   (or restart the run when `restartUnsteerableRun` is enabled).
 * - `'runtime'`: depends on the runtime chosen or negotiated when a turn starts
 *   (for example Codex `app-server` vs `codex exec`, or Devin ACP capabilities);
 *   confirmed on execution start and reused by subsequent turns.
 */
export type AgentSteerCapability = 'runtime' | 'supported' | 'unsupported';

export interface LobeAgentConfig {
  /**
   * Agency configuration: device binding, heterogeneous agent provider, etc.
   */
  agencyConfig?: LobeAgentAgencyConfig;

  avatar?: string;
  backgroundColor?: string;

  chatConfig: LobeAgentChatConfig;

  /**
   * Editor content (JSON format)
   * Used to save the complete state of the rich text editor, including special nodes like mention
   */
  editorData?: any;

  fewShots?: FewShots;
  files?: FileItem[];
  id?: string;
  /**
   * knowledge bases
   */
  knowledgeBases?: KnowledgeBaseItem[];

  /**
   * Language model used by the agent
   * @default gpt-4o-mini
   */
  model: string;
  /**
   * The agent's personal name (e.g. "Alice", "小艾") — the identity it is
   * addressed by. Distinct from {@link LobeAgentConfig.title}, which describes
   * the role it plays ("Health Assistant" / "健康助手"). Optional: agents
   * created before this field existed have no name.
   */
  name?: string;

  /**
   * Opening message
   */
  openingMessage?: string;

  /**
   * Opening questions
   */
  openingQuestions?: string[];
  /**
   * Language model parameters
   */
  params: LLMParams;

  /**
   * Enabled plugins. Each entry is either a legacy bare identifier string
   * (implicit pinned) or a tri-state `{ identifier, mode }` object — see
   * `AgentPluginEntry` / `parsePluginEntry`. Prefer the read helpers
   * (`getActivePluginIds`, `getPinnedPluginIds`, `getDisabledPluginIds`,
   * `getPluginMode`) over reading this field directly.
   */
  plugins?: AgentPluginEntry[];
  /** Character sheet — traits and artwork; see {@link AgentProfile}. */
  profile?: AgentProfile | null;

  /**
   *  Model provider
   */
  provider?: string;

  /**
   * Server-resolved live-steer capability of this agent, populated when the
   * agent config is loaded so the client knows before the first stream event
   * whether follow-ups join the running turn or wait in the tray.
   */
  steerCapability?: AgentSteerCapability;

  /**
   * System role
   */
  systemRole: string;

  /**
   * The role the agent plays, shown as its display label across the app
   * (see {@link LobeAgentConfig.name} for the personal name).
   */
  title?: string;

  /**
   * Text-to-speech service
   */
  tts: LobeAgentTTSConfig;

  /**
   * Flag for assistants generated automatically (e.g., from templates)
   */
  virtual?: boolean;
}

export type LobeAgentConfigKeys =
  keyof LobeAgentConfig | ['params', keyof LobeAgentConfig['params']];

/**
 * Zod schema for creating a new agent.
 * Covers all user-configurable fields; system fields (id, userId, timestamps) are excluded.
 */
export const CreateAgentSchema = z.object({
  agencyConfig: z.custom<LobeAgentAgencyConfig>().optional(),
  avatar: z.string().nullish(),
  backgroundColor: z.string().nullish(),
  chatConfig: AgentChatConfigSchema.optional(),
  description: z.string().nullish(),
  editorData: z.unknown().optional(),
  fewShots: z.unknown().optional(),
  marketIdentifier: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  model: z.string().nullish(),
  name: z.string().nullish(),
  openingMessage: z.string().nullish(),
  openingQuestions: z.array(z.string()).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  plugins: z.array(AgentPluginEntrySchema).optional(),
  provider: z.string().nullish(),
  sessionGroupId: z.string().nullish(),
  systemRole: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  title: z.string().nullish(),
  tts: z.custom<LobeAgentTTSConfig>().optional(),
  virtual: z.boolean().nullish(),
  /**
   * `private` keeps the agent visible only to its creator within the workspace;
   * `public` (default) makes it visible to every workspace member. Ignored in
   * personal mode (no workspaceId).
   */
  visibility: z.enum(['private', 'public']).optional(),
});

export type CreateAgentConfig = z.infer<typeof CreateAgentSchema>;

// Agent database item type (independent from schema)
export interface AgentItem {
  agencyConfig?: LobeAgentAgencyConfig | null;
  avatar?: string | null;
  backgroundColor?: string | null;
  chatConfig?: LobeAgentChatConfig | null;
  clientId?: string | null;
  createdAt: Date;
  /** The agent that created this one; empty when a person did. */
  createdByAgentId?: string | null;
  /** The run in which `createdByAgentId` created this agent. */
  createdByOperationId?: string | null;
  description?: string | null;
  editorData?: any | null;
  fewShots?: any | null;
  id: string;
  /** Market agent identifier for published agents */
  marketIdentifier?: string | null;
  /** Default extension bag for values with no column and no home in `profile`. */
  metadata?: Record<string, unknown> | null;
  model?: string | null;
  /** Personal name of the agent — see {@link LobeAgentConfig.name}. */
  name?: string | null;
  openingMessage?: string | null;
  openingQuestions?: string[];
  params?: any;
  plugins?: AgentPluginEntry[];
  /** Character sheet — traits and artwork; see {@link AgentProfile}. */
  profile?: AgentProfile | null;
  provider?: string | null;
  /** Session group ID for direct grouping */
  sessionGroupId?: string | null;
  slug?: string | null;
  /**
   * The society (agent org) this agent belongs to, or `null` for a standalone
   * one. A real column rather than a metadata key: agents get listed and
   * filtered by it.
   */
  societyId?: string | null;
  /** Server-resolved live-steer capability populated on agent load. */
  steerCapability?: AgentSteerCapability;
  systemRole?: string | null;
  tags?: string[];
  title?: string | null;
  tts?: LobeAgentTTSConfig | null;
  updatedAt: Date;
  userId: string;
  virtual?: boolean | null;
  /**
   * Workspace-scoped visibility. `public` (default) = every workspace member
   * can see this agent; `private` = creator-only. Ignored in personal mode.
   */
  visibility?: 'private' | 'public';
  /** Owning workspace; null for personal (non-workspace) agents. */
  workspaceId?: string | null;
}
