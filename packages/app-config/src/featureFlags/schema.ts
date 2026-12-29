import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import type { IFeatureFlagsState } from '@lobechat/types';
import { z } from 'zod';

// Define a union type for feature flag values: either boolean or array of user IDs
const FeatureFlagValue = z.union([z.boolean(), z.array(z.string())]);
const isDev = process.env.NODE_ENV === 'development';

export const FeatureFlagsSchema = z.object({
  check_updates: FeatureFlagValue.optional(),

  // settings
  provider_settings: FeatureFlagValue.optional(),

  openai_api_key: FeatureFlagValue.optional(),
  openai_proxy_url: FeatureFlagValue.optional(),

  // profile
  api_key_manage: FeatureFlagValue.optional(),
  edit_agent: FeatureFlagValue.optional(),

  ai_image: FeatureFlagValue.optional(),
  speech_to_text: FeatureFlagValue.optional(),
  token_counter: FeatureFlagValue.optional(),

  welcome_suggest: FeatureFlagValue.optional(),
  changelog: FeatureFlagValue.optional(),

  market: FeatureFlagValue.optional(),
  knowledge_base: FeatureFlagValue.optional(),

  rag_eval: FeatureFlagValue.optional(),

  /**
   * Rollout gate for relaying LLM calls to the user's device: a model provider
   * only that device can reach (a local Ollama / LM Studio, a private-network
   * endpoint) runs one attempt at a time on the client that started the run,
   * while the agent loop stays on the server. Off: such providers keep being
   * dialed by the server. Array values are user ids.
   */
  agent_llm_relay: FeatureFlagValue.optional(),

  /**
   * Rollout gate for answering a plain chat send to a heterogeneous agent
   * (Claude Code, Codex, …) on an online device before the device dispatch
   * completes; the dispatch runs after the response and a failure lands on the
   * assistant message. Off: the send waits for the device to accept the run.
   * Array values are user ids.
   */
  agent_deferred_hetero_dispatch: FeatureFlagValue.optional(),

  /**
   * Move a new conversation's commands to an idle machine of its project when
   * the device its agent runs on is overloaded, and tell agents on a device
   * how loaded it is. Without an idle machine runs still start as usual. Off: every run executes on the device
   * it is bound to. Server only. Array values are user ids.
   */
  device_load_routing: FeatureFlagValue.optional(),

  /**
   * Keep copies the per-operation tool set already holds out of the agent state
   * blob rewritten at every step (`initialContext.payload.tools`, the manifests
   * of `activatedStepTools`, the deprecated top-level `expertise` mirror); they
   * are restored on load. Off: the blob keeps them inline. Server only;
   * `AGENT_RUNTIME_SLIM_STATE=0|1` overrides it. Array values are user ids (the
   * operation's owner).
   */
  agent_runtime_slim_state: FeatureFlagValue.optional(),

  /**
   * Dashboards: monitoring widgets built by the `builtin-dashboard` agent tool,
   * the home / project dashboard pages, the widget Portal and in-chat widget
   * previews. Off: none of it is reachable and the tool is never offered;
   * already-published widgets keep refreshing on their schedule. Array values
   * are user ids.
   */
  dashboard: FeatureFlagValue.optional(),

  /**
   * MCP Apps: a tool result that declares an interactive `ui://` view renders
   * that view (third-party HTML in a sandboxed iframe) in the conversation and
   * stays on screen when the turn folds. Off: such results render as plain
   * tool results. Array values are user ids.
   */
  mcp_apps: FeatureFlagValue.optional(),

  /**
   * Artboard: the agent's builtin-artboard tool in project conversations, the
   * board card and side panel, and the Artboard Works tab. Off: the tool is
   * never offered and artboard Works are not requested. Array values are user
   * ids.
   */
  artboard: FeatureFlagValue.optional(),

  /**
   * Next message suggestion: once a reply finishes, predict what the user sends
   * next and show it in the empty input (Tab accepts). Off: no prediction is
   * requested and its settings row is hidden. Array values are user ids.
   */
  next_message_suggestion: FeatureFlagValue.optional(),

  /**
   * Inbound webhooks wake Agents: MCP Events subscriptions, generic webhooks (the Agent Profile
   * Webhook tab) and the Automations lists. Off: deliveries are still verified, stored and
   * acknowledged, but run nothing, and the subscription tools, the Webhook and Automations
   * entries are hidden. Array values are user ids.
   */
  webhook: FeatureFlagValue.optional(),

  /**
   * Shows every agent's own knowledge base in the library, the agent profile and the
   * conversation sidebar, and gives agents one tool for documents and knowledge bases instead
   * of two. On by default. Off: the libraries stay hidden and agents keep the two tools; their
   * documents are filed into the libraries either way. Array values are user ids.
   */
  agent_knowledge_space: FeatureFlagValue.optional(),

  /**
   * Multi-agent Channels: the sidebar section, Channel pages and every Channel API, including
   * Agent history reads (`lobe-channel`, `lh channel`). Off: none of it is reachable. Work that
   * was already queued still finishes. Array values are user ids, checked per member.
   */
  channel: FeatureFlagValue.optional(),

  /**
   * Optional business settings tab, read by the server for personal settings. Off: hidden.
   * Array values are user ids.
   */
  cloud_device_bundle: FeatureFlagValue.optional(),
  /**
   * Workspace ids whose settings list the optional business settings tab. Membership is checked
   * on the server. Empty or unset: no workspace lists it.
   */
  cloud_device_bundle_workspaces: z.array(z.string()).optional(),
  /**
   * Optional business rollout read by the server only. Off: every entry and API of it refuses.
   * Array values are user ids (with an optional `rollout:<n>` token).
   */
  subscription_account: FeatureFlagValue.optional(),
  /**
   * The same rollout scoped to workspaces, read by the server: `true` opens it in every workspace,
   * an array lists workspace ids (never user ids, no `rollout:<n>` token). Unset or false: off.
   */
  subscription_account_workspaces: FeatureFlagValue.optional(),

  topic_preview: FeatureFlagValue.optional(),

  /**
   * Large documents: page bodies over the inline threshold go to S3 (gzip), long
   * pages render virtualized, and a page the collaboration room refuses as too
   * large falls back to single-writer editing. Rollout and kill switch only:
   * per-document size limits come from the plan. Off: bodies stay in the
   * database, pages render whole, and a refused page is read-only. Array values
   * are user ids (with an optional `rollout:<n>` token), evaluated per writer.
   */
  large_document: FeatureFlagValue.optional(),

  // internal flag
  dev_dock: FeatureFlagValue.optional(),
  dev_dock_workspaces: z.array(z.string()).optional(),
  // Cloud feature flag. Keep here until cloud owns a separate runtime flag domain.
  auth_captcha: FeatureFlagValue.optional(),
  cloud_promotion: FeatureFlagValue.optional(),
  onboarding_v2: FeatureFlagValue.optional(),
  mobile_sandbox_grant: FeatureFlagValue.optional(),
  mobile_purchase_lock_release: FeatureFlagValue.optional(),

  // the flags below can only be used with commercial license
  // if you want to use it in the commercial usage
  // please contact us for more information: hello@lobehub.com
  commercial_hide_github: FeatureFlagValue.optional(),
  commercial_hide_docs: FeatureFlagValue.optional(),
});

export type IFeatureFlags = z.infer<typeof FeatureFlagsSchema>;

/**
 * Evaluate a feature flag value against a user ID
 * @param flagValue - The feature flag value (boolean or array of user IDs)
 * @param userId - The current user ID
 * @returns boolean indicating if the feature is enabled for the user
 */
// The percentage lives inside the allowlist array (e.g. `['rollout:10', 'user-a']`) instead of a
// new value shape: every reader of the shared snapshot (this schema, develop-center, lobe-admin)
// only accepts `boolean | string[]`, and an unknown shape makes the runtime drop the whole snapshot.
const ROLLOUT_TOKEN_PATTERN = /^rollout:(\d{1,3})$/;

const parseRolloutPercent = (values: string[]): number | undefined => {
  for (const value of values) {
    const match = ROLLOUT_TOKEN_PATTERN.exec(value);
    if (!match) continue;

    const percent = Number(match[1]);
    if (percent <= 100) return percent;
  }
};

const fnv1a = (input: string) => {
  let hash = 0x81_1c_9d_c5;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash >>> 0;
};

export const evaluateFeatureFlag = (
  flagValue: boolean | string[] | undefined,
  userId?: string,
  flagKey = '',
): boolean | undefined => {
  if (typeof flagValue === 'boolean') return flagValue;

  if (Array.isArray(flagValue)) {
    if (!userId) return false;
    if (!ROLLOUT_TOKEN_PATTERN.test(userId) && flagValue.includes(userId)) return true;

    const percent = parseRolloutPercent(flagValue);
    if (percent === undefined) return false;

    return fnv1a(`${flagKey}:${userId}`) % 100 < percent;
  }
};

export const DEFAULT_FEATURE_FLAGS: IFeatureFlags = {
  provider_settings: true,

  openai_api_key: true,
  openai_proxy_url: true,

  api_key_manage: false,
  edit_agent: true,

  ai_image: true,

  check_updates: true,
  welcome_suggest: true,
  token_counter: true,

  knowledge_base: true,
  rag_eval: false,

  // Off until the client executor ships everywhere; allowlist first.
  agent_llm_relay: false,
  agent_deferred_hetero_dispatch: false,
  device_load_routing: false,
  agent_runtime_slim_state: false,

  // Off until an admin publishes a user allowlist or flips it to true.
  dashboard: false,

  // On in development only; production needs an explicit allowlist.
  artboard: isDev,

  // On in development only; production starts with an internal allowlist.
  next_message_suggestion: isDev,

  // Off until an admin publishes a user allowlist or flips it to true.
  mcp_apps: false,
  webhook: false,
  agent_knowledge_space: true,

  // Off until an admin publishes a user allowlist or flips it to true.
  channel: false,

  // Off until an admin publishes a user allowlist or flips it to true.
  cloud_device_bundle: false,

  // Off until an admin publishes a user allowlist or flips it to true.
  subscription_account: false,
  subscription_account_workspaces: false,

  // Off until the backend replaces the preview read; allowlist first.
  topic_preview: false,

  // Off until an admin publishes a user allowlist, a rollout or flips it to true.
  large_document: false,

  dev_dock: isDev,
  auth_captcha: true,
  cloud_promotion: false,
  onboarding_v2: isDev,
  // Server-only: Cloud lets a store sandbox purchase grant entitlement only for user IDs listed
  // explicitly; `true` and percentage rollout count as off, and it never reaches the client state.
  mobile_sandbox_grant: false,
  // Server-only: Cloud releases an unpaid Mobile purchase lock after its grace period for user IDs
  // listed explicitly, or for everyone when `true`; percentage rollout counts as off, and it never
  // reaches the client state.
  mobile_purchase_lock_release: false,

  market: true,
  speech_to_text: true,
  changelog: true,

  // the flags below can only be used with commercial license
  // if you want to use it in the commercial usage
  // please contact us for more information: hello@lobehub.com
  commercial_hide_github: false,
  commercial_hide_docs: false,
};

// The explicit return type pins this mapping to the canonical shared interface:
// adding a flag here without updating `IFeatureFlagsState` (or vice versa) is a
// compile error, so the two can never drift apart.
export const mapFeatureFlagsEnvToState = (
  config: IFeatureFlags,
  userId?: string,
): IFeatureFlagsState => {
  return {
    isAgentEditable: evaluateFeatureFlag(config.edit_agent, userId, 'edit_agent'),

    // Deprecated compatibility field for released desktop clients; see IFeatureFlagsState.
    enableAgentShare: ENABLE_BUSINESS_FEATURES,
    // Deprecated compatibility field for released LobeHub Mobile clients; see IFeatureFlagsState.
    enableGatewayMuxMobile: ENABLE_BUSINESS_FEATURES,
    enableLlmRelay: evaluateFeatureFlag(config.agent_llm_relay, userId, 'agent_llm_relay'),
    enableArtboard: evaluateFeatureFlag(config.artboard, userId, 'artboard'),
    enableNextMessageSuggestion: evaluateFeatureFlag(
      config.next_message_suggestion,
      userId,
      'next_message_suggestion',
    ),
    enableDeferredHeteroDispatch: evaluateFeatureFlag(
      config.agent_deferred_hetero_dispatch,
      userId,
      'agent_deferred_hetero_dispatch',
    ),
    enableDeviceLoadRouting: evaluateFeatureFlag(
      config.device_load_routing,
      userId,
      'device_load_routing',
    ),
    enableSlimAgentState: evaluateFeatureFlag(
      config.agent_runtime_slim_state,
      userId,
      'agent_runtime_slim_state',
    ),
    enableDashboard: evaluateFeatureFlag(config.dashboard, userId, 'dashboard'),
    enableMcpApps: evaluateFeatureFlag(config.mcp_apps, userId, 'mcp_apps'),
    enableWebhook: evaluateFeatureFlag(config.webhook, userId, 'webhook'),
    enableAgentKnowledgeSpace: evaluateFeatureFlag(
      config.agent_knowledge_space,
      userId,
      'agent_knowledge_space',
    ),
    enableChannels: evaluateFeatureFlag(config.channel, userId, 'channel'),
    // Deprecated compatibility field for released desktop clients; see IFeatureFlagsState.
    enableManagedCloudDevice: ENABLE_BUSINESS_FEATURES,
    enableTopicPreview: evaluateFeatureFlag(config.topic_preview, userId, 'topic_preview'),
    enableLargeDocument: evaluateFeatureFlag(config.large_document, userId, 'large_document'),
    showProvider: evaluateFeatureFlag(config.provider_settings, userId, 'provider_settings'),

    showOpenAIApiKey: evaluateFeatureFlag(config.openai_api_key, userId, 'openai_api_key'),
    showOpenAIProxyUrl: evaluateFeatureFlag(config.openai_proxy_url, userId, 'openai_proxy_url'),

    showApiKeyManage: evaluateFeatureFlag(config.api_key_manage, userId, 'api_key_manage'),

    showAiImage: evaluateFeatureFlag(config.ai_image, userId, 'ai_image'),
    showChangelog: evaluateFeatureFlag(config.changelog, userId, 'changelog'),

    enableCheckUpdates: evaluateFeatureFlag(config.check_updates, userId, 'check_updates'),
    showWelcomeSuggest: evaluateFeatureFlag(config.welcome_suggest, userId, 'welcome_suggest'),

    enableKnowledgeBase: evaluateFeatureFlag(config.knowledge_base, userId, 'knowledge_base'),
    enableRAGEval: evaluateFeatureFlag(config.rag_eval, userId, 'rag_eval'),
    enableDevDock: evaluateFeatureFlag(config.dev_dock, userId, 'dev_dock'),
    enableAuthCaptcha: evaluateFeatureFlag(config.auth_captcha, userId, 'auth_captcha'),
    enableOnboardingV2: evaluateFeatureFlag(config.onboarding_v2, userId, 'onboarding_v2'),
    // Deprecated constant for released desktop clients; see IFeatureFlagsState.
    enableNewTierPlans: true,

    showCloudPromotion: evaluateFeatureFlag(config.cloud_promotion, userId, 'cloud_promotion'),
    // Deprecated compatibility field for released LobeHub Mobile clients; see IFeatureFlagsState.
    enableWorkspace: ENABLE_BUSINESS_FEATURES,

    showMarket: evaluateFeatureFlag(config.market, userId, 'market'),
    enableSTT: evaluateFeatureFlag(config.speech_to_text, userId, 'speech_to_text'),
    // Deprecated compatibility field for released LobeHub Mobile clients; see IFeatureFlagsState.
    enableVoiceDictation: ENABLE_BUSINESS_FEATURES,

    hideGitHub: evaluateFeatureFlag(
      config.commercial_hide_github,
      userId,
      'commercial_hide_github',
    ),
    hideDocs: evaluateFeatureFlag(config.commercial_hide_docs, userId, 'commercial_hide_docs'),
  };
};

export type { IFeatureFlagsState };
