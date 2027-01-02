import type { AiFullModelCard } from 'model-bank';
import type { PartialDeep } from 'type-fest';

import type {
  GlobalLLMProviderKey,
  UserDefaultAgent,
  UserImageConfig,
  UserServiceModelConfig,
} from './user/settings';

/**
 * Resolved server feature flags, keyed for the client. The canonical mapping
 * lives in `@lobechat/app-config`'s `mapFeatureFlagsEnvToState`, whose explicit
 * return-type annotation pins it to this interface — add a flag there and the
 * compiler forces the field to be added here (and vice versa).
 *
 * Deliberately a `type` alias: aliases carry an implicit index signature, so
 * existing `as Record<string, unknown>` conversions keep compiling.
 */
export type IFeatureFlagsState = {
  /**
   * @deprecated The `agent_share` flag is retired. Always equals
   * `ENABLE_BUSINESS_FEATURES` because released desktop clients still read it to
   * show the share entry. Remove once those clients are no longer supported.
   */
  enableAgentShare: boolean;
  enableArtboard: boolean | undefined;
  enableAuthCaptcha: boolean | undefined;
  /**
   * Multi-agent Channels (`channel`). Off by default: the sidebar section and Channel pages are
   * hidden and the Channel APIs answer FORBIDDEN.
   */
  enableChannels: boolean | undefined;
  enableCheckUpdates: boolean | undefined;
  /**
   * Dashboards and the `builtin-dashboard` agent tool (`dashboard`). Off by
   * default: the pages, Portal view, in-chat previews and the tool are hidden
   * and the widget / dashboard APIs answer FORBIDDEN.
   */
  enableDashboard: boolean | undefined;
  enableDevDock: boolean | undefined;
  /**
   * @deprecated The new subscription tiers are always on. Kept as a constant
   * `true` because released desktop clients still read it and fall back to the
   * retired plans when it is missing. Remove once those clients are no longer
   * supported.
   */
  enableNewTierPlans: true;
  /**
   * @deprecated The `agent_gateway_mux_mobile` flag is retired. Always equals
   * `ENABLE_BUSINESS_FEATURES` (the value Cloud already served) because
   * released LobeHub Mobile clients still read it to pick the v2 gateway
   * socket. Remove once those clients are no longer supported.
   */
  enableGatewayMuxMobile: boolean;
  enableKnowledgeBase: boolean | undefined;
  /**
   * Rollout gate for relaying LLM calls of device-only model providers to the
   * client that started the run (`agent_llm_relay`). The client declares itself
   * as an executor only when this is on; the server checks it again.
   */
  enableLlmRelay: boolean | undefined;
  /**
   * A plain chat send to a heterogeneous agent on an online device returns
   * before the device dispatch completes (`agent_deferred_hetero_dispatch`).
   */
  enableDeferredHeteroDispatch: boolean | undefined;
  /**
   * @deprecated The `managed_cloud_device` flag is retired. Always equals
   * `ENABLE_BUSINESS_FEATURES` because released desktop clients still read it to
   * show the entry that creates a managed cloud device. Remove once those
   * clients are no longer supported.
   */
  enableManagedCloudDevice: boolean;
  /**
   * @deprecated The `mcp_apps` flag is retired and MCP Apps are always on. Always
   * `true` because released desktop clients still read it and render a tool
   * result's `ui://` view only when it is. Remove once those clients are no
   * longer supported.
   */
  enableMcpApps: boolean;
  /** Predicted next message in the empty input (`next_message_suggestion`). */
  enableNextMessageSuggestion: boolean | undefined;
  /**
   * @deprecated The `webhook` flag is retired and inbound webhooks are always on. Always `true`
   * because released desktop clients still read it to show the Webhook and Automations entries.
   * Remove once those clients are no longer supported.
   */
  enableWebhook: boolean;
  /**
   * Every agent has a knowledge base of its own, and one tool for all of them
   * (`agent_knowledge_space`). On by default.
   */
  enableAgentKnowledgeSpace: boolean | undefined;
  enableOnboardingV2: boolean | undefined;
  enableRAGEval: boolean | undefined;
  enableSTT: boolean | undefined;
  /**
   * Leave copies of the operation tool set (and the deprecated top-level
   * `expertise` mirror) out of the persisted agent state blob and restore them
   * on load (`agent_runtime_slim_state`). Server only;
   * `AGENT_RUNTIME_SLIM_STATE` (`0` / `1`) overrides it.
   */
  enableSlimAgentState: boolean | undefined;
  /** The Advanced security settings page (`advanced_security`). Off by default. */
  enableAdvancedSecurity: boolean | undefined;
  /** Hover previews of a topic's final answer (`topic_preview`). */
  enableTopicPreview: boolean | undefined;
  /**
   * Large documents (`large_document`): S3 body tiering, page virtualization and
   * the single-writer fallback for pages too large for a collaboration room.
   * Off by default.
   */
  enableLargeDocument: boolean | undefined;
  /**
   * LobePet desktop companion guide on personal Agent Character Cards (`lobe_pet`): lets
   * users download LobePet and copy the Agent ID for binding. Off by default.
   */
  enableLobePet: boolean | undefined;
  /**
   * @deprecated The `voice_dictation` flag is retired: dictation is on wherever
   * business features are. Always equals `ENABLE_BUSINESS_FEATURES` (the value
   * Cloud already served) because released LobeHub Mobile clients still read
   * it. Web reads `serverConfig.enableBusinessFeatures`. Remove once those
   * clients are no longer supported.
   */
  enableVoiceDictation: boolean;
  /**
   * @deprecated The `workspace` flag is retired: workspaces are on wherever
   * business features are. Always equals `ENABLE_BUSINESS_FEATURES` (the value
   * Cloud already served) because released LobeHub Mobile clients still read
   * it. Web reads `serverConfig.enableBusinessFeatures`; the server reads
   * `ENABLE_BUSINESS_FEATURES`. Remove once those clients are no longer
   * supported.
   */
  enableWorkspace: boolean;
  hideDocs: boolean | undefined;
  hideGitHub: boolean | undefined;
  isAgentEditable: boolean | undefined;
  showAiImage: boolean | undefined;
  showChangelog: boolean | undefined;
  showCloudPromotion: boolean | undefined;
  showMarket: boolean | undefined;
  showOpenAIApiKey: boolean | undefined;
  showOpenAIProxyUrl: boolean | undefined;
  showProvider: boolean | undefined;
  showWelcomeSuggest: boolean | undefined;
};

export type GlobalMemoryLayer = 'activity' | 'context' | 'identity' | 'preference';

export interface MemoryAgentPublicConfig {
  baseURL?: string;
  contextLimit?: number;
  model?: string;
  provider?: string;
}

export interface MemoryLayerExtractorPublicConfig extends MemoryAgentPublicConfig {
  layers?: Partial<Record<GlobalMemoryLayer, string>>;
}

export interface GlobalMemoryExtractionConfig {
  agentGateKeeper: MemoryAgentPublicConfig;
  agentLayerExtractor: MemoryLayerExtractorPublicConfig;
  concurrency?: number;
  embedding?: MemoryAgentPublicConfig;
}

export interface GlobalMemoryConfig {
  userMemory?: GlobalMemoryExtractionConfig;
}

export interface MultimodalUnderstandingConfig {
  model: string;
  provider: string;
}

export interface ServerModelProviderConfig {
  enabled?: boolean;
  enabledModels?: string[];
  fetchOnClient?: boolean;
  /**
   * the model lists defined in server
   */
  serverModelLists?: AiFullModelCard[];
}

export type ServerLanguageModel = Partial<Record<GlobalLLMProviderKey, ServerModelProviderConfig>>;

export interface GlobalServerConfig {
  /**
   * Which Agent Gateway wire protocol this deployment's gateway can serve:
   * `2` when it exposes the per-user multiplexed socket (`/v2/ws`), `1` when
   * it only has the per-operation one (`/ws`). Absent ⇒ 1.
   *
   * A capability, not a rollout switch: the client may only pick the
   * multiplexed transport where the server says it exists, and there is no
   * negotiation on the socket itself — dialing `/v2/ws` on a gateway without
   * it is a 404 with nothing to fall back to until the client gives up.
   */
  agentGatewayProtocol?: 1 | 2;
  /**
   * Agent Gateway URL for WebSocket-based agent execution.
   * When set, the SPA can offload agent execution to the server and receive
   * events via the Gateway instead of running the agent loop client-side.
   */
  agentGatewayUrl?: string;
  /**
   * Agent identity providers this deployment has credentials for
   * (`agent-mail`). Empty means an agent cannot be given an address
   * here, so the identity settings have nothing to offer.
   */
  agentIdentityProviders?: string[];
  aiProvider: ServerLanguageModel;
  /** Origin the app runs on. The sign-in pages may be served on another one and return to it. */
  appOrigin?: string;
  defaultAgent?: PartialDeep<UserDefaultAgent>;
  /** Whether the server has DEVICE_GATEWAY_URL configured, independent of its public URL. */
  deviceGatewayConfigured?: boolean;
  /** Set when the only device gateway is the Go one. It takes tickets of this server. */
  deviceGatewayEngine?: 'go-v1';
  /**
   * Public Device Gateway base URL (`DEVICE_GATEWAY_PUBLIC_URL`). Absent when not
   * configured; clients then keep the address they manage themselves.
   */
  deviceGatewayUrl?: string;
  disableEmailPassword?: boolean;
  enableBusinessFeatures?: boolean;
  enableComposio?: boolean;
  /**
   * @deprecated
   */
  enabledOAuthSSO?: boolean;
  enableEmailVerification?: boolean;
  /**
   * Whether Gateway mode is available for app-level agent execution.
   */
  enableGatewayMode?: boolean;
  /**
   * Whether the API service in Go answers below `/rpc` of this server (`GO_API_URL`). Only then
   * can a user choose it in Labs.
   */
  enableGoApi?: boolean;
  /** Passkeys bound to a former RP ID still work, so the sign-in page offers them separately. */
  enableLegacyPasskey?: boolean;
  enableLobehubSkill?: boolean;
  enableMagicLink?: boolean;
  enableMarketTrustedClient?: boolean;
  enableMultimodalUnderstanding?: boolean;
  /** Pages collaborate live through the gateway's document rooms (LobeHub Cloud). */
  enablePageCollab?: boolean;
  enableUploadFileToServer?: boolean;
  /** Workspace pages collaborate live through the gateway's durable rooms (LobeHub Cloud). */
  enableWorkspacePageCollab?: boolean;
  /**
   * Origin of `EDGE_URL`, else of `LOBEHUB_URL`, when set without a path: the host the
   * server builds `/f/:id` file links on. It may differ from the host the client runs on, so the client
   * counts it as this app when it recognizes file links.
   */
  fileLinkOrigin?: string;
  /**
   * Where to follow turns of the Go engine. Sent only by a deployment that has it;
   * without it the client runs everything on the previous engine (`hasGoEngine`).
   */
  goAgentGatewayUrl?: string;
  image?: PartialDeep<UserImageConfig>;
  /**
   * Whether the server can relay an LLM call to a browser tab (Agent Gateway
   * with its service token + Redis). The one-shot relay is used only then.
   */
  llmRelayAvailable?: boolean;
  memory?: GlobalMemoryConfig;
  multimodalUnderstanding?: MultimodalUnderstandingConfig;
  oAuthSSOProviders?: string[];
  /**
   * Public issuer of the built-in OIDC provider (`APP_URL` + `/oidc`) — the
   * exact value the provider signs into tokens and discovery. Clients show
   * this to developers instead of their own origin, which differs behind a
   * reverse proxy or on desktop.
   */
  oidcIssuer?: string;
  /**
   * Public address of the separate OIDC service (`OIDC_PUBLIC_URL`). LobeHub's own clients sign in
   * and renew there: its endpoints have the paths of `/oidc` without that prefix, such as
   * `<oidcPublicUrl>/token`. Absent when the server has no such service; clients then use `/oidc`
   * of the server itself.
   */
  oidcPublicUrl?: string;
  /** The domain that new passkeys are bound to. An app asks the system for those of this one. */
  passkeyDomain?: string;
  /**
   * The sandbox the page agent edits pages in: Market (needs the user's Market
   * authorization unless the trusted client is configured), Onlyboxes, or none.
   */
  sandbox?: 'market' | 'onlyboxes' | 'unconfigured';
  systemAgent?: PartialDeep<UserServiceModelConfig>;
  telemetry: {
    langfuse?: boolean;
  };
  /**
   * `TOOL_NAME_MAX_LENGTH`: the length at which a function-call tool name gets
   * compressed to an opaque `MD5HASH_…`, `0` disabling that compression.
   * Exposed to the client because the client-driven chat path builds the tool
   * payload in the browser, where the server env isn't visible — without this
   * the var would only take effect in gateway (server-run) mode.
   * Undefined means "not configured": the default (64) applies.
   */
  toolNameMaxLength?: number;
}

export interface GlobalBillboardItemLocaleFields {
  description?: string;
  linkLabel?: string;
  title?: string;
}

export interface GlobalBillboardItem {
  /**
   * In-app action enum as delivered by the platform (unvalidated string).
   * The client narrows it at runtime against the registry in
   * `src/features/Billboard/actions.ts`; unrecognized values fall back to `linkUrl`.
   */
  action?: string | null;
  cover?: string | null;
  description: string;
  /**
   * Override copy per locale. Falls back to the default fields when the locale or a field within it is missing.
   */
  i18n?: Record<string, GlobalBillboardItemLocaleFields>;
  id: number;
  linkLabel?: string | null;
  linkUrl?: string | null;
  title: string;
}

export interface GlobalBillboardLocaleFields {
  title?: string;
}

export interface GlobalBillboard {
  endAt: string;
  /**
   * Override billboard-level fields per locale (currently only title). Falls back to the default title when missing.
   */
  i18n?: Record<string, GlobalBillboardLocaleFields>;
  id: number;
  items: GlobalBillboardItem[];
  slug: string;
  startAt: string;
  title: string;
}

export interface GlobalRuntimeConfig {
  billboard?: GlobalBillboard | null;
  serverConfig: GlobalServerConfig;
  serverFeatureFlags: IFeatureFlagsState;
}
