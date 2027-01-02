import { type ReasoningEffortLevel, ReasoningEffortLevelSchema } from 'model-bank/aiModel';
import { z } from 'zod';

import type { SearchMode } from '../search';
import type { TopicGroupMode } from '../topic';
import type { UserMemoryEffort } from '../user/settings/memory';
import type { RuntimeEnvConfig } from './agentConfig';

export interface WorkingModel {
  model: string;
  provider: string;
}

export interface AgentMemoryChatConfig {
  memory?: {
    effort?: UserMemoryEffort;
    enabled?: boolean;
    toolPermission?: 'read-only' | 'read-write';
  };
}

export interface AgentSelfIterationChatConfig {
  selfIteration?: {
    /**
     * Legacy per-agent switch, kept so stored configs still parse. Ignored: Labs →
     * Self-evolving (`preference.lab.enableSelfLearning`) is the only self-iteration control.
     */
    enabled?: boolean;
  };
}

/** Execution owner of a topic. Missing values predate harness selection. */
export type AgentHarness = 'go-v1' | 'legacy';

/** The options an agent has for the engine of its topics. */
export type AgentHarnessMode = 'always-new' | 'always-old' | 'new-topics';

/** Who changed the engine of an agent or a topic, and when. Written by the server only. */
export interface HarnessChange {
  at: string;
  /** Identifier of the user or operator. Clients can read it, so it is never an address. */
  by: string;
  source: 'dc' | 'user';
}

/** The last change of the engine of a topic. */
export interface TopicHarnessChange extends Omit<HarnessChange, 'source'> {
  /**
   * `agent`: a round of the topic followed the setting of its agent. That is no switch of the topic
   * itself, `at` is the time of that setting and `by` the agent.
   * `rollout`: nobody chose. The share of topics that get the new engine brought it, and `by` says
   * which one: `new-topics` or `existing-topics`.
   */
  source: 'agent' | 'rollout' | HarnessChange['source'];
  /** Missing in changes from before topics could go back, which were all to `go-v1`. */
  to?: AgentHarness;
}

export type LobePetLookKind = 'auto' | 'live2d' | 'studio' | 'vrm';

export const LOBE_PET_DISPLAY_NAME_MAX_LENGTH = 20;
export const LOBE_PET_GREETING_MAX_LENGTH = 120;

export interface AgentLobePetChatConfig {
  /**
   * LobePet desktop companion display preferences for this agent.
   */
  lobePet?: {
    /** Optional desktop display name override (defaults to the agent's own name). */
    displayName?: string;
    /** Whether desktop companion display is enabled for this agent. */
    enabled?: boolean;
    /** Optional short greeting or note shown in LobePet. */
    greeting?: string;
    /** Preferred character look type hint for LobePet. */
    preferredLookKind?: LobePetLookKind;
  };
}

export interface LobeAgentChatConfig
  extends AgentLobePetChatConfig, AgentMemoryChatConfig, AgentSelfIterationChatConfig {
  /**
   * The last time the agent decided for all of its topics, kept while it only decides for new
   * ones. Written with `newTopicHarness`.
   */
  allTopicsHarnessChange?: { at?: string; to: AgentHarness };
  /**
   * Disable context caching
   */
  disableContextCaching?: boolean;

  /** Vault keys opted out for this agent. Existing and new credentials default to enabled. */
  disabledCredentialKeys?: string[];

  /**
   * Whether to enable adaptive thinking (Claude Opus 4.6)
   */
  enableAdaptiveThinking?: boolean;
  /**
   * Whether the agent runs in agent mode (full tool access) vs chat mode
   * (only runtime-managed tools like KB / memory / web-browsing).
   * Treat undefined as `true` — agent mode is the default.
   */
  enableAgentMode?: boolean;
  /**
   * Whether to auto-scroll during AI streaming output
   * undefined = use global setting
   */
  enableAutoScrollOnStreaming?: boolean;
  /**
   * Enable history message compression threshold
   * @deprecated Use enableContextCompression instead
   */
  enableCompressHistory?: boolean;
  /**
   * Enable context compression
   * When enabled, old messages will be compressed into summaries when token threshold is reached
   */
  enableContextCompression?: boolean;
  enableFollowUpChips?: boolean;
  /**
   * Enable historical message count
   */
  enableHistoryCount?: boolean;
  enableMaxTokens?: boolean;
  /**
   * Whether to enable reasoning
   */
  enableReasoning?: boolean;
  /**
   * Custom reasoning effort level
   */
  enableReasoningEffort?: boolean;
  /**
   * Whether stale tool results (overwritten file reads, outdated browser
   * snapshots, old command output) are replaced with short placeholders in the
   * model context to save tokens.
   * Treat undefined as `true` — trimming is the default.
   */
  enableStaleToolResultTrim?: boolean;
  /**
   * Whether to enable streaming output
   */
  enableStreaming?: boolean;
  /** With `newTopicHarness = 'go-v1'`: existing topics use that engine too, not only new ones. */
  harnessForAllTopics?: boolean;
  /**
   * Number of historical messages
   */
  historyCount?: number;
  /**
   * Image aspect ratio for image generation models
   */
  imageAspectRatio?: string;
  /**
   * Image aspect ratio for Nano Banana 2 (supports extra-wide 1:4, 4:1, 1:8, 8:1)
   */
  imageAspectRatio2?: string;
  /**
   * Image resolution for image generation models. The levels a model offers come from its
   * card's `parameters.resolution` (1K / 2K / 4K when absent); 8K only where a card lists it.
   */
  imageResolution?: '1K' | '2K' | '4K' | '8K';
  /**
   * Image resolution for image generation models (with 512 support)
   */
  imageResolution2?: '512' | '1K' | '2K' | '4K';
  inputTemplate?: string;
  /**
   * The engine of new topics. `legacy` also means that existing topics use the previous engine, see
   * `chooseTopicHarness` of `@lobechat/const/harness`. Missing means that nobody chose: such topics
   * use the previous engine as well, and take part in the rollout of the new one.
   * Written only by `agent.setAgentHarness`: other writes of the config leave it as it is.
   */
  newTopicHarness?: AgentHarness;
  /** The last change of `newTopicHarness`. */
  newTopicHarnessChange?: HarnessChange;

  reasoningBudgetToken?: number;
  /**
   * Reasoning budget token for models with 32k max (GLM-5/GLM-4.7)
   */
  reasoningBudgetToken32k?: number;
  /**
   * Reasoning budget token for models with 80k max (Qwen3 series)
   */
  reasoningBudgetToken80k?: number;
  /**
   * Explicit reasoning effort; only sub-agent overrides still read it from the
   * agent config. Levels outside the model card's `reasoningEffort.levels` are
   * not sent.
   */
  reasoningEffort?: ReasoningEffortLevel;
  /**
   * Selects the Responses API reasoning execution mode.
   */
  reasoningMode?: 'standard' | 'pro';
  /**
   * Runtime environment configuration (desktop only)
   */
  runtimeEnv?: RuntimeEnvConfig;
  searchFCModel?: WorkingModel;

  searchMode?: SearchMode;
  /**
   * Skill activate mode:
   * - 'auto': Default tools (LobeTools, Skills, SkillStore, etc.) are always active,
   *   allowing AI to autonomously activate tools, run skills, and install new skills.
   * - 'manual': Only user-selected tools/skills are active, giving precise control.
   */
  skillActivateMode?: 'auto' | 'manual';

  /**
   * How the agent talks: its tone, wording and catchphrases ("dry humour, short sentences").
   * Read by its replies and by the acknowledgement that opens one, which never sees the system
   * role. Says nothing about what the agent does. Empty or unset adds nothing.
   */
  speakingStyle?: string;

  /**
   * Output text verbosity control
   */
  textVerbosity?: 'low' | 'medium' | 'high';

  thinking?: 'disabled' | 'auto' | 'enabled';

  thinkingBudget?: number;
  /**
   * Tool-resolution mode. When set it overrides the `enableAgentMode` derivation:
   * - `agent`  full default toolset + plugins + always-on tools
   * - `chat`   strict runtime-managed allow-list (KB / memory / web-browsing)
   * - `custom` the toolset is EXACTLY the agent's declared plugins — nothing
   *            auto-injected. For focused builtin sub-agents (e.g. the verifier).
   */
  toolMode?: 'agent' | 'chat' | 'custom';
  /**
   * Maximum length for tool execution result content (in characters)
   * This prevents context overflow when sending tool results back to LLM
   * @default 6000
   */
  toolResultMaxLength?: number;

  /**
   * Agent-specific topic list organization preference.
   */
  topicGroupMode?: TopicGroupMode;

  /**
   * Topic sources (triggers) this agent's sidebar lists, e.g. `chat`, `bot`,
   * `webhook`. Unset means the default (`chat` + `bot`).
   */
  topicSources?: string[];

  urlContext?: boolean;

  useModelBuiltinSearch?: boolean;

  /**
   * The agent's own word for working (e.g. "Drafting"), shown in place of the default
   * "Working" wherever its reply in progress is described, such as a Channel's typing line.
   * Empty or unset keeps the default. Several, separated by `|`, take a random one per reply; see
   * {@link splitWorkingStatusTexts}.
   */
  workingStatusText?: string;
}

/** Longest text for working; it shares one line with the agent's name. */
export const WORKING_STATUS_TEXT_MAX_LENGTH = 20;

/** Most texts for working an agent may have, one of which stands on each reply. */
export const WORKING_STATUS_TEXTS_MAX = 10;

/** Longest `workingStatusText` value: every text at its longest, with a spaced separator each. */
export const WORKING_STATUS_VALUE_MAX_LENGTH =
  WORKING_STATUS_TEXTS_MAX * (WORKING_STATUS_TEXT_MAX_LENGTH + 3);

/**
 * The texts in a `workingStatusText`, separated by `|` or the full-width `｜` a Chinese keyboard
 * types. A slash separates nothing: it belongs to texts such as "A/B 测试中".
 */
export const splitWorkingStatusTexts = (value?: string | null): string[] => {
  const texts = (value ?? '')
    .split(/[|｜]/)
    .map((text) => [...text.trim()].slice(0, WORKING_STATUS_TEXT_MAX_LENGTH).join('').trim())
    .filter(Boolean);

  return [...new Set(texts)].slice(0, WORKING_STATUS_TEXTS_MAX);
};

/** Longest `speakingStyle` an agent may set; every reply and every opening line carries it. */
export const SPEAKING_STYLE_MAX_LENGTH = 500;

/**
 * Zod schema for RuntimeEnvConfig
 */
export const RuntimeEnvConfigSchema = z.object({
  workingDirectory: z.string().optional(),
});

export const MemoryChatConfigSchema = z.object({
  memory: z
    .object({
      effort: z.enum(['low', 'medium', 'high']).optional(),
      enabled: z.boolean().optional(),
      toolPermission: z.enum(['read-only', 'read-write']).optional(),
    })
    .optional(),
});

export const SelfIterationChatConfigSchema = z.object({
  selfIteration: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
});

export const LobePetChatConfigSchema = z.object({
  lobePet: z
    .object({
      displayName: z.string().max(LOBE_PET_DISPLAY_NAME_MAX_LENGTH).optional(),
      enabled: z.boolean().optional(),
      greeting: z.string().max(LOBE_PET_GREETING_MAX_LENGTH).optional(),
      preferredLookKind: z.enum(['auto', 'live2d', 'studio', 'vrm']).optional(),
    })
    .optional(),
});

export const AgentChatConfigSchema = z
  .object({
    disableContextCaching: z.boolean().optional(),
    disabledCredentialKeys: z.array(z.string()).optional(),
    enableAdaptiveThinking: z.boolean().optional(),
    enableAgentMode: z.boolean().optional(),
    toolMode: z.enum(['agent', 'chat', 'custom']).optional(),
    enableAutoScrollOnStreaming: z.boolean().optional(),
    enableCompressHistory: z.boolean().optional(),
    enableContextCompression: z.boolean().optional(),
    enableFollowUpChips: z.boolean().optional(),
    enableHistoryCount: z.boolean().optional(),
    enableMaxTokens: z.boolean().optional(),
    enableReasoning: z.boolean().optional(),
    enableReasoningEffort: z.boolean().optional(),
    enableStreaming: z.boolean().optional(),
    enableStaleToolResultTrim: z.boolean().optional(),
    historyCount: z.number().optional(),
    imageAspectRatio: z.string().optional(),
    imageAspectRatio2: z.string().optional(),
    imageResolution: z.enum(['1K', '2K', '4K', '8K']).optional(),
    imageResolution2: z.enum(['512', '1K', '2K', '4K']).optional(),
    newTopicHarness: z.enum(['legacy', 'go-v1']).optional(),
    runtimeEnv: RuntimeEnvConfigSchema.optional(),
    reasoningBudgetToken: z.number().optional(),
    reasoningBudgetToken32k: z.number().optional(),
    reasoningBudgetToken80k: z.number().optional(),
    reasoningEffort: ReasoningEffortLevelSchema.optional(),
    reasoningMode: z.enum(['standard', 'pro']).optional(),
    searchFCModel: z
      .object({
        model: z.string(),
        provider: z.string(),
      })
      .optional(),
    searchMode: z.enum(['off', 'on', 'auto']).optional(),
    skillActivateMode: z.enum(['auto', 'manual']).optional(),
    speakingStyle: z.string().max(SPEAKING_STYLE_MAX_LENGTH).optional(),
    textVerbosity: z.enum(['low', 'medium', 'high']).optional(),
    thinking: z.enum(['disabled', 'auto', 'enabled']).optional(),
    thinkingBudget: z.number().optional(),
    toolResultMaxLength: z.number().default(25000),
    topicGroupMode: z
      .enum(['byTime', 'byProject', 'flat', 'byStatus', 'byAgent', 'byDevice'])
      .optional(),
    topicSources: z.array(z.string()).optional(),
    urlContext: z.boolean().optional(),
    useModelBuiltinSearch: z.boolean().optional(),
    workingStatusText: z.string().max(WORKING_STATUS_VALUE_MAX_LENGTH).optional(),
  })
  .merge(LobePetChatConfigSchema)
  .merge(MemoryChatConfigSchema)
  .merge(SelfIterationChatConfigSchema);
