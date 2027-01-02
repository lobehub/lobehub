import type { WorkingDirConfigValue } from '../device';
import type { LobeAgentChatConfig } from './chatConfig';
import type { AgentGraph } from './graph';
import { hasAnyCliFlag, hasCliConfigKey } from './heteroCliArgs';
import type { HeterogeneousAgentType, LocalHeterogeneousAgentType } from './heterogeneousAgent';
import {
  EXTERNAL_AGENT_TYPES,
  HETEROGENEOUS_AGENT_CONFIGS,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from './heterogeneousAgent';
import type {
  CodexSpeedMode,
  HeterogeneousAgentMode,
  HeterogeneousCatalogAgentType,
  HeterogeneousReasoningEffort,
  HeterogeneousReasoningEffortLevel,
  HeterogeneousSpeedMode,
} from './heteroSelectorCapabilities';
import {
  applyHeteroSelection,
  buildHeteroExecArgs,
  buildHeteroSpawnArgs,
  getHeteroSelectorCapability,
  HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
} from './heteroSelectorCapabilities';

export { buildHeteroExecArgs, buildHeteroSpawnArgs };

export type HeterogeneousAgentModelCatalogErrorCode =
  | 'auth_required'
  | 'cli_not_found'
  | 'command_failed'
  | 'device_unavailable'
  | 'timeout'
  | 'unsupported_client'
  | 'unsupported_configuration';

/** One model reported by a heterogeneous CLI's device-local model catalog. */
export interface HeterogeneousAgentModel {
  /** The level the CLI uses for this model when no effort is picked. */
  defaultEffort?: HeterogeneousReasoningEffortLevel;
  /** Reasoning levels reported for a base model. */
  effortLevels?: readonly HeterogeneousReasoningEffortLevel[];
  /** Exact value accepted by the provider's native model selector. Treat as opaque. */
  id: string;
  /** Whether the CLI resolves its default model to this entry. */
  isDefault?: boolean;
  /** Optional human-readable model label. */
  label?: string;
  /** Model identifier shown when the CLI does not provide a separate display label. */
  modelId: string;
  /** Provider or CLI family, used only for display grouping. */
  providerId: string;
  /** Account-specific speed options reported by the execution device. */
  speedModes?: CodexSpeedMode[];
}

export interface ListHeterogeneousAgentModelsParams {
  args?: string[];
  command?: string;
  cwd?: string;
  env?: Record<string, string>;
  type: HeterogeneousCatalogAgentType;
}

export interface HeterogeneousAgentModelCatalogSuccess {
  models: HeterogeneousAgentModel[];
  status: 'success';
  updatedAt: number;
}

export interface HeterogeneousAgentModelCatalogFailure {
  error: {
    code: HeterogeneousAgentModelCatalogErrorCode;
    message: string;
  };
  status: 'error';
  updatedAt: number;
}

export type HeterogeneousAgentModelCatalog =
  HeterogeneousAgentModelCatalogFailure | HeterogeneousAgentModelCatalogSuccess;

/** Authentication source used by a heterogeneous agent CLI. */
export type HeterogeneousAuthMode = 'api' | 'subscription';

/**
 * Reference-only user-provider API binding for a heterogeneous agent.
 * Provider credentials are resolved at launch and are never persisted here.
 */
export interface HeterogeneousProviderApiConfig {
  /** Primary model used by the CLI. */
  model: string;
  /** User provider whose runtime credentials are resolved locally. */
  providerId: string;
  /** Optional model used for fast/background work. Defaults to the primary model. */
  smallFastModel?: string | null;
  /** Omitted by existing records; any omitted source is a user-provider binding. */
  source?: 'provider';
}

export * from './serverDefaultHeterogeneous';

/** Deployment-owned API binding whose provider and credentials stay on the server. */
export interface HeterogeneousServerDefaultApiConfig {
  /** Model id from the deployment's enabled model catalog. */
  model: string;
  source: 'server-default';
}

export type HeterogeneousApiConfig =
  HeterogeneousProviderApiConfig | HeterogeneousServerDefaultApiConfig;

/**
 * Heterogeneous agent provider configuration.
 * When set, the assistant delegates execution to an external agent runtime
 * instead of using the built-in model runtime.
 *
 * Two families of hetero agents are supported:
 *
 * - **Local CLI** (`amp` | `claude-code` | `codebuddy` | `codex` |
 *   `cursor` | `droid` | `grok-build` | `kimi-code` | `opencode` | `pi` | `qoder` | `trae`):
 *   spawned as a child process on the desktop or a connected device; uses
 *   `command`, `args`, `env`, `systemContext`.
 *
 * - **External agent** (`openclaw` | `hermes` | `external`): an agent with its own
 *   runtime, identity and memory, run one turn at a time on this desktop when
 *   `executionTarget` is `local`, or on a machine connected via `lh connect` when it
 *   is `device`. `externalAgentId` selects which one (see its doc).
 */
export type ExternalAgentDelivery = 'device' | 'inbox';

export interface HeterogeneousProviderConfig {
  /** Credential-free API binding used when `authMode` is `api`. */
  apiConfig?: HeterogeneousApiConfig;
  /** Additional CLI arguments for the agent command (local CLI only). */
  args?: string[];
  /** Defaults to `subscription` for backwards compatibility. */
  authMode?: HeterogeneousAuthMode;
  /** Command to spawn the agent (e.g. 'claude') (local CLI only). */
  command?: string;
  /**
   * How an `external` agent's runs reach it.
   * - `device` (default): sent to the machine it is registered on (`lh connect external`);
   * - `inbox`: queued for a hosted agent that runs on its own platform. It takes them with its
   *   agent inbox key (`/api/v1/agent/inbox`) and posts each reply there; nothing runs on any
   *   machine of ours.
   */
  delivery?: ExternalAgentDelivery;
  /**
   * Reasoning effort, surfaced through the chat-input model selector and
   * translated into the provider-specific CLI flags/config at spawn time.
   * Omitted or `'default'` values are displayed as Default in the UI and are
   * not passed as CLI overrides, so the CLI can keep its own settings, env
   * vars, and account defaults.
   */
  effort?: HeterogeneousReasoningEffort;
  /** Custom environment variables (local CLI only). */
  env?: Record<string, string>;
  /**
   * Which external agent runs this agent (external agents only).
   * - `external`: the id the agent is registered under on its device
   *   (`~/.lobehub/external-agents/<id>.json`), which holds its command;
   * - `openclaw`: the named OpenClaw agent (defaults to `'main'`);
   * - `hermes`: unused.
   */
  externalAgentId?: string;
  /**
   * Amp agent mode, surfaced through the chat-input selector and translated
   * into `--mode <mode>` at spawn time. Omitted or `'default'` values leave
   * Amp's own account and environment defaults in control.
   */
  mode?: HeterogeneousAgentMode;
  /**
   * CLI model, surfaced through the chat-input model selector and translated
   * into the provider-specific model override at spawn time. Empty / omitted
   * values are displayed as Default in the UI, but are not passed as CLI flags
   * so the CLI can keep its own settings, env vars, and account defaults.
   */
  model?: string;
  /** @deprecated Read through `resolveExternalAgentId`; written by older clients for OpenClaw. */
  platformAgentId?: string;
  /**
   * Speed mode (Codex only), surfaced through the chat-input model selector
   * and translated into the `service_tier` CLI config at spawn time. Omitted
   * or `'default'` values are displayed as Standard in the UI and are not
   * passed as CLI overrides, so the CLI keeps its own settings and account
   * defaults.
   */
  speed?: HeterogeneousSpeedMode;
  /**
   * Static context prepended to every user prompt before it reaches the agent CLI.
   * Use this to prime the agent with workspace conventions, rules, or instructions
   * that should apply to every conversation.
   * Combined with any runtime-generated context (e.g. cloned repo list).
   */
  systemContext?: string;
  /** Agent runtime type, derived from the shared heterogeneous-agent descriptor catalog. */
  type: HeterogeneousAgentType;
}

export interface HeterogeneousTopicModel {
  model: string;
  provider: string;
}

/**
 * Everything a topic pins for a heterogeneous run: the model/provider pair from
 * the top-level `topics.model`/`provider` columns plus the reasoning effort and
 * speed from `topics.metadata.heteroEffort` / `heteroSpeed`. Each part is
 * optional — a topic may pin an effort or speed without a model (runtimes
 * without a model selector) or the other way round.
 */
export interface HeterogeneousTopicPin extends Partial<HeterogeneousTopicModel> {
  effort?: HeterogeneousReasoningEffort;
  speed?: HeterogeneousSpeedMode;
}

/**
 * The effort and speed a newly created topic snapshots from the agent, so later
 * agent edits do not change a running conversation. Speed is resolved through
 * the selector capability, which also reads legacy `service_tier` CLI args.
 *
 * Like effort, speed is snapshotted only when the agent sets it explicitly. An
 * agent without a speed emits no CLI flag, so the CLI's own config (for Codex,
 * `service_tier` in `~/.codex/config.toml`) decides; pinning a resolved
 * Standard there would claim a choice that never reaches the CLI.
 */
export const resolveHeterogeneousTopicRuntimeSnapshot = (
  config: HeterogeneousProviderConfig | undefined,
): { heteroEffort?: HeterogeneousReasoningEffort; heteroSpeed?: HeterogeneousSpeedMode } => {
  if (!config) return {};
  const speedCapability = getHeteroSelectorCapability(config.type)?.speed;
  const hasExplicitSpeed =
    config.speed !== undefined ||
    !!speedCapability?.encodings.some((encoding) =>
      encoding.kind === 'flag'
        ? hasAnyCliFlag(config.args ?? [], encoding.flags)
        : hasCliConfigKey(config.args ?? [], encoding.key),
    );
  const speed = hasExplicitSpeed ? speedCapability?.resolve(config) : undefined;
  return {
    ...(config.effort === undefined ? {} : { heteroEffort: config.effort }),
    ...(speed === undefined ? {} : { heteroSpeed: speed }),
  };
};

/**
 * Resolve the topic-level model snapshot for a heterogeneous provider.
 *
 * Server-default API models intentionally remain Agent-scoped: unlike a user-provider
 * binding, their deployment-owned provider identity cannot be represented by the topic's
 * model/provider pair. Their topic execution therefore ignores any stale pin from another
 * auth mode and follows the current Agent config.
 */
export const resolveHeterogeneousProviderTopicModel = (
  config: HeterogeneousProviderConfig,
): HeterogeneousTopicModel | undefined => {
  if (config.authMode === 'api') {
    if (!config.apiConfig || config.apiConfig.source === 'server-default') return undefined;
    return { model: config.apiConfig.model, provider: config.apiConfig.providerId };
  }

  const model = getHeteroSelectorCapability(config.type)?.model?.resolve(config);
  return model ? { model, provider: config.type } : undefined;
};

/**
 * Resolves the provider for an explicit model-only Task override.
 *
 * Use when:
 * - Creating a Task or filling missing fields on an older Task.
 *
 * Expects:
 * - The assignee's current heterogeneous runtime configuration.
 *
 * Returns:
 * - The runtime provider for subscription/local auth, or the personal API binding ID.
 * - Null when API auth has no Topic-compatible binding; do not infer a wrapper provider.
 * - Undefined for a regular Agent, which uses its model/provider snapshot.
 *
 * The previous native-only lookup deliberately omitted API auth. Task callers
 * also need the API binding identity so model-only input cannot become codex/openai.
 */
export const getHeterogeneousTaskModelProvider = (
  config: HeterogeneousProviderConfig | null | undefined,
): string | null | undefined => {
  if (!config) return undefined;
  if (config.authMode !== 'api') return config.type;
  return resolveHeterogeneousProviderTopicModel(config)?.provider || null;
};

/**
 * Narrows a per-run model override (a Task's `model`/`provider`) to one the
 * external runtime can execute.
 *
 * Use when:
 * - Applying a Task override to a heterogeneous Agent before dispatch or display.
 *
 * Expects:
 * - The Agent's heterogeneous provider and the raw override pair.
 *
 * Returns:
 * - The pair to apply: the runtime's own provider under subscription/local auth,
 *   or the Agent's current personal API binding under API auth.
 * - Undefined for anything else. Agent rows keep a wrapper `model`/`provider`
 *   (a runtime ID such as `codex/openai`, or an ordinary chat model from an
 *   earlier configuration). Neither names a CLI model, so it must not become
 *   `--model` or replace an API binding.
 */
export const resolveHeterogeneousModelOverride = (
  config: HeterogeneousProviderConfig,
  override: { model?: string | null; provider?: string | null },
): HeterogeneousTopicModel | undefined => {
  const model = override.model?.trim();
  if (!model || HETEROGENEOUS_AGENT_TYPES.has(model)) return undefined;
  const provider = override.provider || undefined;

  if (config.authMode === 'api') {
    const binding = resolveHeterogeneousProviderTopicModel(config);
    return binding && provider === binding.provider ? { model, provider } : undefined;
  }

  return !provider || provider === config.type ? { model, provider: config.type } : undefined;
};

const applyTopicModelPin = (
  config: HeterogeneousProviderConfig,
  topicModel: HeterogeneousTopicPin | undefined,
): HeterogeneousProviderConfig => {
  if (!topicModel?.model) return config;

  if (config.authMode === 'api') {
    const apiConfig = config.apiConfig;
    // Server-default is Agent-scoped. In particular, do not turn it back into a
    // user-provider binding when this topic retains a pin from an earlier auth mode.
    if (apiConfig?.source === 'server-default') return config;
    if (!topicModel.provider || topicModel.provider === config.type) return config;
    return {
      ...config,
      apiConfig: {
        model: topicModel.model,
        providerId: topicModel.provider,
        ...(apiConfig?.providerId === topicModel.provider
          ? { smallFastModel: apiConfig.smallFastModel }
          : {}),
      },
    };
  }

  if (topicModel.provider !== config.type) return config;
  return {
    ...config,
    ...applyHeteroSelection(config, { model: topicModel.model }),
  };
};

/**
 * Overlay a topic's pins (model/provider, reasoning effort and speed) on the
 * agent's heterogeneous provider config. The model pin follows the auth-mode
 * rules of {@link applyTopicModelPin}; effort and speed are plain CLI-level
 * overrides, so they apply when supported by the effective model — independent
 * of whether a model was pinned. `'default'` is a real pin (it drops the
 * agent's effort or Fast flag for this topic), only `undefined` keeps the agent
 * value.
 */
export const applyTopicModelToHeterogeneousProvider = (
  config: HeterogeneousProviderConfig,
  topicModel: HeterogeneousTopicPin | undefined,
): HeterogeneousProviderConfig => {
  const withModel = applyTopicModelPin(config, topicModel);
  const capability = getHeteroSelectorCapability(withModel.type);
  if (!capability) return withModel;
  const model =
    (withModel.authMode === 'api'
      ? withModel.apiConfig?.model
      : capability.model?.resolve(withModel)) ?? HETEROGENEOUS_AGENT_DEFAULT_SELECTION;

  // Only overridden dimensions may enter the selection: a present key also
  // clears that dimension's inherited CLI args.
  const selection: { effort?: HeterogeneousReasoningEffort; speed?: HeterogeneousSpeedMode } = {};
  const { effort, speed } = topicModel ?? {};
  /** Auth-mode changes can reject the topic model while leaving its old pins behind. */
  if (effort !== undefined && capability.effort) {
    selection.effort =
      effort === HETEROGENEOUS_AGENT_DEFAULT_SELECTION ||
      capability.effort.levels(model).includes(effort)
        ? effort
        : HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
  }
  if (speed !== undefined && capability.speed) {
    selection.speed = speed;
  }
  if (Object.keys(selection).length === 0) return withModel;

  return { ...withModel, ...applyHeteroSelection(withModel, selection) };
};

/**
 * Applies a Workspace member's own model choice to a heterogeneous Agent.
 *
 * Use when:
 * - Resolving the config a member's run (or new topic) uses on a public
 *   Workspace Agent in member-selection mode.
 *
 * Expects:
 * - An override that already passed the policy gate
 *   (`resolveEffectiveMemberModelOverride`). Members store the CLI model with
 *   the runtime type as provider (`{ model: 'opus', provider: 'claude-code' }`).
 *
 * Returns:
 * - The config with the member's CLI model, or the config unchanged when the
 *   override cannot run on this runtime (another runtime's model or an ordinary
 *   chat model) or the Agent uses API auth.
 */
export const applyMemberModelOverrideToHeterogeneousProvider = (
  config: HeterogeneousProviderConfig,
  override: { model?: string | null; provider?: string | null } | null | undefined,
): HeterogeneousProviderConfig => {
  // Under API auth the model comes from the Agent's API binding; a member never picks it.
  if (!override || config.authMode === 'api') return config;
  const pin = resolveHeterogeneousModelOverride(config, override);
  return pin ? applyTopicModelToHeterogeneousProvider(config, pin) : config;
};

const HETEROGENEOUS_AGENT_TYPES = new Set<string>([
  ...HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
  ...EXTERNAL_AGENT_TYPES,
]);

/**
 * Whether `provider` names a heterogeneous runtime (e.g. `claude-code`) rather
 * than a model provider. A member's model choice saved for a heterogeneous
 * Agent uses it, and that choice must never run as an ordinary chat model.
 */
export const isHeterogeneousRuntimeProvider = (provider: string | null | undefined): boolean =>
  !!provider && HETEROGENEOUS_AGENT_TYPES.has(provider);

/**
 * The external agent an agent row runs on. Older clients wrote OpenClaw's agent name as
 * `platformAgentId`; it is read as the same thing.
 */
export const resolveExternalAgentId = (
  config: Pick<HeterogeneousProviderConfig, 'externalAgentId' | 'platformAgentId'> | undefined,
): string | undefined =>
  config?.externalAgentId?.trim() || config?.platformAgentId?.trim() || undefined;

const LEGACY_COMMAND_INFERENCE_TYPES = new Set<LocalHeterogeneousAgentType>([
  'claude-code',
  'codex',
]);

interface LegacyHeterogeneousProviderConfig extends HeterogeneousProviderConfig {
  adapterType?: unknown;
}

const resolveKnownHeterogeneousAgentType = (value: unknown): HeterogeneousAgentType | undefined => {
  if (typeof value !== 'string' || !value) return;
  if (!HETEROGENEOUS_AGENT_TYPES.has(value)) {
    throw new Error(`Unknown heterogeneous agent type: "${value}"`);
  }
  return value as HeterogeneousAgentType;
};

/**
 * Upgrade a persisted provider config written before `type` became required.
 *
 * New callers must always write `type`; this compatibility path exists because
 * `agents.agency_config` is JSONB and older rows are not runtime-schema parsed
 * or backfilled. The old renderer preferred `adapterType`, then recognized
 * Claude/Codex from `command`, and otherwise defaulted to Claude Code.
 */
export const normalizeHeterogeneousProviderConfig = (
  config: HeterogeneousProviderConfig,
): HeterogeneousProviderConfig => {
  const legacyConfig = config as LegacyHeterogeneousProviderConfig;
  const explicitType = resolveKnownHeterogeneousAgentType(legacyConfig.type);
  if (explicitType && legacyConfig.adapterType === undefined) return config;

  const adapterType = explicitType
    ? undefined
    : resolveKnownHeterogeneousAgentType(legacyConfig.adapterType);
  const normalizedCommand = config.command?.trim().toLowerCase();
  const inferredType = normalizedCommand
    ? HETEROGENEOUS_AGENT_CONFIGS.find(
        ({ defaultCommand, type }) =>
          LEGACY_COMMAND_INFERENCE_TYPES.has(type) &&
          normalizedCommand.includes(defaultCommand.toLowerCase()),
      )?.type
    : undefined;
  const type = explicitType ?? adapterType ?? inferredType ?? 'claude-code';
  const normalizedConfig = { ...legacyConfig };
  delete normalizedConfig.adapterType;

  return { ...normalizedConfig, type };
};

const normalizeAgencyConfigHeterogeneousProvider = (
  agencyConfig: LobeAgentAgencyConfig | null | undefined,
): LobeAgentAgencyConfig | undefined => {
  const base = agencyConfig ?? undefined;
  if (!base?.heterogeneousProvider) return base;

  const heterogeneousProvider = normalizeHeterogeneousProviderConfig(base.heterogeneousProvider);
  return heterogeneousProvider === base.heterogeneousProvider
    ? base
    : { ...base, heterogeneousProvider };
};

/**
 * Where an agent runs.
 * - `none`    : no execution environment — plain chat, no built-in run tools
 * - `auto`    : auto-pick a device — when exactly one is online it is activated
 *               automatically; with several online the model selects one via the
 *               remote-device tool. The ONLY mode that touches a device the user
 *               did not explicitly select. Opt-in: never a silent default.
 * - `local`   : run on the user's Electron desktop (desktop only)
 * - `device`  : dispatched to an `lh connect` device identified by `boundDeviceId`
 * - `sandbox` : server-spawned cloud sandbox
 *
 * Platform task agents (`openclaw` | `hermes`) support `local` and `device` targets.
 */
export type DeviceExecutionTarget = 'auto' | 'device' | 'local' | 'none' | 'sandbox';

export type ExecutionPlanUnroutedReason =
  /** `auto` mode with more than one device online — the model must pick one */
  | 'ambiguous-online-devices'
  /** an explicitly bound device exists but is offline — never silently fall back */
  | 'bound-device-offline'
  /**
   * device-capable target (`auto` / `local` / `device`) but no device selected —
   * nothing bound/requested, and not the `auto` single-online-device case
   */
  | 'no-bound-device'
  /** `auto` mode but no device online at all */
  | 'no-online-device';

/**
 * Where (and whether) a run executes, resolved ONCE at the entry point.
 * Downstream layers consume the plan instead of re-deriving the answer from
 * `executionTarget` / `boundDeviceId` / online state themselves.
 *
 * `target` is the EFFECTIVE execution target (platform defaults and coercions
 * applied; degraded to `none` when device access is denied) — consumers must
 * read it instead of re-resolving `agencyConfig.executionTarget`.
 */
export type ExecutionPlan = { target: DeviceExecutionTarget } &
  /** route execution / device tools to this device (the local machine is a registered device) */
  (
    | { deviceId: string; kind: 'device' }
    /**
     * Device-targeted but no routable device right now. The run proceeds without
     * an active device; the remote-device proxy may let the model activate one
     * mid-run (native agents), or the caller may treat this as a hard error
     * (hetero dispatch).
     */
    | { kind: 'device-unrouted'; reason: ExecutionPlanUnroutedReason }
    /**
     * Bound to a managed cloud device that is not online yet but can be woken.
     * The run stays on this device: callers wake it before they dispatch to it,
     * and tool calls that reach it while it starts answer `DEVICE_WAKING`.
     */
    | { deviceId: string; kind: 'device-wakeable' }
    /** plain chat — no execution environment, no run tools, no device ever */
    | { kind: 'none' }
    /** ephemeral cloud sandbox */
    | { kind: 'sandbox' }
  );

/**
 * Whether a workspace member may override the agent's shared execution target.
 *
 * - `member`: the shared config is a default; each member may override it
 * - `fixed`: every caller must use the shared execution target
 *
 * Missing values intentionally resolve as `member` for backwards compatibility.
 */
export type ExecutionTargetSelectionPolicy = 'fixed' | 'member';

/**
 * Controls whether a workspace agent always uses its shared model or lets
 * each member choose a personal model for that agent.
 *
 * Missing values resolve contextually: public Workspace Agents inherit the
 * current `member` default, while personal/private Agents remain fixed.
 */
export type AgentModelSelectionPolicy = 'fixed' | 'member';

/**
 * Controls who may publish a share link for the topics a workspace agent
 * holds.
 *
 * The permission is about the AGENT's topics, not just one's own: `member`
 * (the default, which missing values resolve to) lets every workspace member
 * publish any of this agent's topics they can open — including topics other
 * members created. `restricted` narrows publishing to the agent's creator and
 * workspace owners, the same "creator or workspace owner" bucket the
 * Permission page's `canManage` uses.
 *
 * Only *publishing* is gated. Revoking a link (or the private placeholder the
 * share popover creates on open) is never restricted: taking a topic back out
 * of circulation is always safe, and blocking the placeholder would leave a
 * restricted member staring at a popover that cannot load.
 */
export type AgentTopicSharePolicy = 'member' | 'restricted';

/**
 * Agent agency configuration.
 * Contains settings for agent execution modes and device binding.
 */
export interface LobeAgentAgencyConfig {
  /**
   * Device ID of the machine connected via `lh connect`.
   * Required when `executionTarget === 'device'`.
   */
  boundDeviceId?: string;
  /**
   * Whether to route this agent through a graph-style orchestration runtime
   * (Graph Agent). Undefined means the agent uses the default runtime path.
   *
   * The graph is the agent's behavior definition — node policies, routing
   * conditions and data contracts — so it lives on the agency config (how the
   * agent behaves and executes) rather than the chat config (per-session
   * preferences). This lets an agent evolve its own behavior by evolving its
   * graph nodes.
   */
  enableGraphMode?: boolean;
  /**
   * Execution target for the hetero agent. When omitted, resolves to a
   * platform default: `'local'` on desktop and `'none'` on web.
   */
  executionTarget?: DeviceExecutionTarget;
  /**
   * Workspace execution-target selection policy. A fixed `device` target is
   * valid only with a public workspace device; other fixed targets do not bind
   * a device.
   */
  executionTargetSelectionPolicy?: ExecutionTargetSelectionPolicy;
  /**
   * Graph Agent behavior definition. The `AgentGraph` snapshot describing
   * nodes, edges, field contracts and routing conditions for graph-style
   * orchestration. Together with `enableGraphMode`, this is the agent's
   * behavior body — one graph is one agent.
   */
  graph?: null | AgentGraph;
  heterogeneousProvider?: HeterogeneousProviderConfig;
  /**
   * Confine the run's shell commands to the device sandbox. A *modifier* on
   * `executionTarget: 'local'`, not a target of its own — the run still goes to
   * the same machine through the same routing, it is only what the spawned
   * command may touch that changes (writes limited to the working directory,
   * no network).
   *
   * Modelled as a flag rather than a sixth `DeviceExecutionTarget` deliberately:
   * every existing routing rule (web coercion, gateway upgrade, bot-trigger
   * promotion, fixed-workspace policy) stays literally unchanged, and the flag
   * composes if sandboxed execution later extends to `device` targets.
   *
   * Only shell commands are affected. File tools (`writeFile` / `editFile`) run
   * in the desktop process itself, and heterogeneous CLI agents spawn through
   * their own path — neither passes through the sandboxed runner. Say
   * "commands" in user-facing copy, never "the agent".
   */
  localSandbox?: boolean;
  /**
   * Let the sandboxed commands reach the package-registry allowlist. Only
   * meaningful with {@link localSandbox}; defaults to off.
   *
   * A separate field rather than a tri-state on `localSandbox` because the two
   * answer different questions ("fence this?" vs "may the fence let installs
   * through?"), and because the network choice must survive toggling the
   * sandbox off and back on.
   *
   * Never means "the network is open" — the sandbox backend rejects a catch-all
   * allowlist outright, so this opens a fixed set of registries and forges.
   * User-facing copy must not promise more than that.
   */
  localSandboxNetwork?: boolean;
  /**
   * Workspace model-selection policy. `fixed` keeps the shared agent model
   * authoritative; `member` enables a per-user model override stored in
   * `workspace_user_settings.preference`. Missing values on public Workspace
   * Agents resolve to `member` for legacy rows.
   */
  modelSelectionPolicy?: AgentModelSelectionPolicy;
  /**
   * Per-driver snapshots of previously configured heterogeneous provider blocks,
   * keyed by driver `type` (e.g. `claude-code`, `codex`). Populated when an
   * agent switches away from a heterogeneous driver so switching back restores
   * its auth mode, model defaults, env vars, and launch source without cross-driver
   * leakage.
   */
  savedHeterogeneousProviders?: Partial<Record<string, HeterogeneousProviderConfig>>;
  /**
   * Model override for sub-agents this agent spawns via
   * `lobe-agent.callSubAgent`. When unset (or nulled to clear a previous
   * override), sub-agents follow the parent run's effective model — same
   * provider, same model. Configurable in the params panel; `null` rather than
   * `undefined` marks the cleared state because the config deep-merge skips
   * `undefined` and would resurrect the old override.
   */
  subagent?: {
    /**
     * chatConfig overrides (thinking / reasoning-effort extend params) for the
     * overridden sub-agent model, merged over the parent's chatConfig at spawn.
     * Only meaningful together with a `model` override — when sub-agents follow
     * the parent model they inherit the parent's chatConfig wholesale, so the
     * effort follows automatically.
     */
    chatConfig?: Partial<LobeAgentChatConfig> | null;
    model?: string | null;
    provider?: string | null;
  };
  /**
   * Who may publish a share link for this agent's topics. Missing values
   * resolve to `member` for legacy rows — see {@link AgentTopicSharePolicy}.
   *
   * Enforced server-side in the topic share procedures; the share controls only
   * mirror it so a restricted member sees a disabled button with a reason
   * instead of a request that fails.
   */
  topicSharePolicy?: AgentTopicSharePolicy;
  /**
   * Ad-hoc verify criteria mounted directly on this agent, in addition to any
   * `verifyRubricId`. Use for one-off checks that don't warrant a reusable
   * rubric. References `verify_criteria.id`.
   */
  verifyCriteriaIds?: string[];
  /**
   * Verify (delivery checker) rubric (reusable criteria template) mounted on
   * this agent. Every run instantiates this rubric's criteria — together with
   * any `verifyCriteriaIds` — into its check plan. References `verify_rubrics.id`.
   */
  verifyRubricId?: string;
  /**
   * Per-device working directory source chosen for this agent. Key = `deviceId`
   * (the local machine uses its own gateway deviceId, so local and remote share
   * one model). This is the **agent-level** source in the resolution precedence:
   *
   *   `topic.metadata.workingDirectory`
   *     > effective path of `workingDirByDevice[targetDeviceId]`
   *     > `device.defaultCwd`
   *
   * Legacy values are plain path strings. New git-aware values may carry `git`
   * metadata; when `git.activeWorktree` is present, that active worktree is the
   * effective cwd while `path` remains the source/recent entry.
   * Each device value is a complete selection: updating it replaces the value,
   * including Git metadata. Other devices are preserved; `undefined` deletes
   * an explicitly patched device entry.
   *
   * Keyed per device so switching the bound device never resolves a path that
   * only exists on another machine. Persisted (server-synced) so the choice
   * follows the user across sessions / ends.
   */
  workingDirByDevice?: Record<string, WorkingDirConfigValue>;
  /**
   * Workspace working-directory selection policy. `fixed` makes every member's
   * run use the agent's own directory on its fixed device
   * (`workingDirByDevice[boundDeviceId]`), ignoring the directory a member
   * picked for a topic or a project folder they started in. Only takes effect
   * together with a `fixed` device target — see
   * {@link isWorkingDirectorySelectionFixed}. Missing values resolve to
   * `member`.
   */
  workingDirectorySelectionPolicy?: ExecutionTargetSelectionPolicy;
}

/**
 * The `agencyConfig` keys that govern every workspace member rather than the
 * agent's own behaviour, and which only the agent's creator or the workspace
 * primary owner may write.
 *
 * Any surface that writes `agencyConfig` has to account for these: the TRPC
 * writer strips them from an unauthorized patch, and the public API — whose
 * schema cannot express them at all — must never drop them, not even when
 * clearing the column.
 */
export const AGENT_PERMISSION_POLICY_KEYS = [
  'executionTargetSelectionPolicy',
  'modelSelectionPolicy',
  'topicSharePolicy',
  'workingDirectorySelectionPolicy',
] as const satisfies readonly (keyof LobeAgentAgencyConfig)[];

/**
 * Explicit defaults written when a workspace agent is created.
 *
 * Members may choose their own model and execution environment, and may share
 * the agent's topics, by default. Legacy public Workspace rows without these
 * policies resolve to the same `member` defaults at runtime. The
 * working-directory policy is left out on purpose: a missing value is `member`,
 * and it only means something once an author fixes the device.
 */
export const DEFAULT_WORKSPACE_AGENT_SELECTION_POLICIES = {
  executionTargetSelectionPolicy: 'member',
  modelSelectionPolicy: 'member',
  topicSharePolicy: 'member',
} as const satisfies Pick<
  LobeAgentAgencyConfig,
  'executionTargetSelectionPolicy' | 'modelSelectionPolicy' | 'topicSharePolicy'
>;

/**
 * Whether a run must use the agent's own working directory.
 *
 * A directory only exists on one machine, so pinning it means nothing unless
 * the machine is pinned too: the policy applies only while the execution
 * target is fixed to a device. Pass the EFFECTIVE config (after
 * {@link resolveAgentAgencyConfig}), which already lifts both policies for a
 * managing caller and for a private agent.
 */
/**
 * The policy half of {@link isWorkingDirectorySelectionFixed}, readable from
 * the redacted summary a use-only member receives (`redactAgentConfig` keeps
 * the selection policies and `executionTarget` but drops `boundDeviceId`).
 * For display only: the server still resolves the full check on the real row.
 */
export const hasFixedWorkingDirectoryPolicy = (
  agencyConfig:
    | Pick<
        LobeAgentAgencyConfig,
        'executionTarget' | 'executionTargetSelectionPolicy' | 'workingDirectorySelectionPolicy'
      >
    | null
    | undefined,
): boolean =>
  agencyConfig?.workingDirectorySelectionPolicy === 'fixed' &&
  agencyConfig.executionTargetSelectionPolicy === 'fixed' &&
  agencyConfig.executionTarget === 'device';

export const isWorkingDirectorySelectionFixed = (
  agencyConfig:
    | Pick<
        LobeAgentAgencyConfig,
        | 'boundDeviceId'
        | 'executionTarget'
        | 'executionTargetSelectionPolicy'
        | 'workingDirectorySelectionPolicy'
      >
    | null
    | undefined,
): boolean => hasFixedWorkingDirectoryPolicy(agencyConfig) && !!agencyConfig?.boundDeviceId;

/**
 * The directory a fixed-directory run is held to: the source path of the
 * agent's own pick on its fixed device. `undefined` when the directory is not
 * fixed, or when the author never picked one there (the run then falls back
 * to the device's default directory).
 */
export const getFixedAgentWorkingDirectory = (
  agencyConfig:
    | Pick<
        LobeAgentAgencyConfig,
        | 'boundDeviceId'
        | 'executionTarget'
        | 'executionTargetSelectionPolicy'
        | 'workingDirByDevice'
        | 'workingDirectorySelectionPolicy'
      >
    | null
    | undefined,
): string | undefined => {
  if (!isWorkingDirectorySelectionFixed(agencyConfig)) return undefined;
  const entry = agencyConfig?.workingDirByDevice?.[agencyConfig.boundDeviceId!];
  if (!entry) return undefined;
  return typeof entry === 'string' ? entry : entry.path;
};

/**
 * Whether a run may start in `path` on `deviceId` under the agent's
 * working-directory policy. Always true unless the directory is fixed.
 */
export const allowsAgentWorkingDirectory = (
  agencyConfig: Parameters<typeof getFixedAgentWorkingDirectory>[0],
  target: { deviceId?: string | null; path?: string | null },
): boolean => {
  if (!isWorkingDirectorySelectionFixed(agencyConfig)) return true;
  if (target.deviceId !== agencyConfig?.boundDeviceId) return false;
  const fixed = getFixedAgentWorkingDirectory(agencyConfig);
  // Both sides are absolute paths on one machine; only a trailing separator
  // may differ between where they were recorded.
  const trim = (value: string) => (value.length > 1 ? value.replace(/[/\\]+$/, '') : value);
  return !!fixed && !!target.path && trim(fixed) === trim(target.path);
};

/**
 * Resolve who may publish a share link for a topic held by this agent.
 *
 * Personal (non-workspace) agents are never restricted — there is no one else
 * to restrict — and legacy workspace rows without the field keep the `member`
 * behaviour they were created with.
 */
export const resolveAgentTopicSharePolicy = (
  shared: Pick<AgentTopicShareSubject, 'agencyConfig' | 'workspaceId'>,
): AgentTopicSharePolicy => {
  if (!shared.workspaceId) return 'member';

  return shared.agencyConfig?.topicSharePolicy ?? 'member';
};

/** The agent fields a topic-share decision reads. */
export interface AgentTopicShareSubject {
  agencyConfig?: Pick<LobeAgentAgencyConfig, 'topicSharePolicy'> | null;
  /** Creator of the agent — always allowed to publish its topics. */
  userId?: string | null;
  workspaceId?: string | null;
}

/**
 * Whether `viewerId` may publish a share link for a topic held by this agent.
 *
 * The bypass bucket is deliberately the same one the Permission page calls
 * `canManage`: the agent's creator, or a workspace owner (which the caller
 * resolves — server-side from RBAC, client-side from the workspace role).
 */
export const canPublishAgentTopicLink = (
  agent: AgentTopicShareSubject | null | undefined,
  viewer: { isWorkspaceOwner?: boolean; userId?: string | null },
): boolean => {
  // No agent resolved (legacy session-only topic, or a row this caller cannot
  // see): there is no policy to apply, so fall back to the role gate alone.
  if (!agent) return true;
  if (resolveAgentTopicSharePolicy(agent) === 'member') return true;
  if (viewer.isWorkspaceOwner) return true;

  return !!agent.userId && agent.userId === viewer.userId;
};

/**
 * The raw override merge behind {@link resolveAgencyConfig}, without the
 * `fixed`-policy short-circuit. The owner path of
 * {@link resolveAgentAgencyConfig} needs it directly: the stored selection
 * policy constrains members, not the owner, so the owner's own override
 * applies even while the shared policy is `fixed`.
 */
const applyAgencyConfigOverride = (
  base: LobeAgentAgencyConfig | undefined,
  override:
    | Pick<
        LobeAgentAgencyConfig,
        'boundDeviceId' | 'executionTarget' | 'localSandbox' | 'localSandboxNetwork'
      >
    | null
    | undefined,
): LobeAgentAgencyConfig | undefined => {
  if (!override) return base;
  const hasTarget = override.executionTarget !== undefined;
  const hasDevice = override.boundDeviceId !== undefined;
  // `false` is a real value here — a member turning the sandbox (or its network
  // allowance) back off must override a shared `true`, so test for presence,
  // not truthiness.
  const hasLocalSandbox = override.localSandbox !== undefined;
  const hasLocalSandboxNetwork = override.localSandboxNetwork !== undefined;
  if (!hasTarget && !hasDevice && !hasLocalSandbox && !hasLocalSandboxNetwork) return base;
  return {
    ...base,
    ...(hasTarget ? { executionTarget: override.executionTarget } : {}),
    ...(hasDevice ? { boundDeviceId: override.boundDeviceId } : {}),
    ...(hasLocalSandbox ? { localSandbox: override.localSandbox } : {}),
    ...(hasLocalSandboxNetwork ? { localSandboxNetwork: override.localSandboxNetwork } : {}),
  };
};

/**
 * The workspace-shared `agencyConfig` on the agent row is one row per agent —
 * inherently a *single* execution decision for the whole workspace. Real users
 * want each member to pick their own machine independently (see
 * `UserPreference.agentDeviceOverrides`). This helper merges the shared
 * baseline with the caller's per-agent override so every code path — client
 * device switcher, server dispatch, workingDir resolution — sees one
 * consistent "effective" config.
 *
 * Rules:
 * - `fixed` shared config ignores the caller override entirely
 * - `override.executionTarget` wins when set; falls back to shared
 * - `override.boundDeviceId` wins when set; falls back to shared
 * - `override.localSandbox` wins when set; falls back to shared. It rides along
 *   with the target because it qualifies *this member's* local execution — one
 *   member sandboxing their own machine says nothing about anyone else's.
 * - Nothing else (heterogeneousProvider, verifyRubricId, workingDirByDevice)
 *   is overridable — those describe the agent, not this user's routing
 *
 * A `null`-ish `override` is a no-op — safe to call on personal agents (where
 * no override ever exists) or on paths that don't yet know about the current
 * user's preference.
 */
export const resolveAgencyConfig = (
  agencyConfig: LobeAgentAgencyConfig | null | undefined,
  override:
    | Pick<
        LobeAgentAgencyConfig,
        'boundDeviceId' | 'executionTarget' | 'localSandbox' | 'localSandboxNetwork'
      >
    | null
    | undefined,
): LobeAgentAgencyConfig | undefined => {
  const base = normalizeAgencyConfigHeterogeneousProvider(agencyConfig);
  if (base?.executionTargetSelectionPolicy === 'fixed') return base;
  return applyAgencyConfigOverride(base, override);
};

export interface AgentAgencyConfigContext {
  /** Author/admin callers manage the shared config instead of using member overrides. */
  canManage?: boolean;
  visibility?: 'private' | 'public';
  workspaceId?: string | null;
}

/**
 * Whether an agent's execution target is one workspace-wide setting.
 *
 * A public Workspace Agent has one shared default: the `agencyConfig` on the
 * agent row, which member cards always show. A member may still run on their
 * own pick through an explicit "Only me" override
 * ({@link applicableAgentDeviceOverride}).
 *
 * Private Workspace Agents (one runner, their owner) and personal agents keep
 * their per-user semantics.
 */
export const isSharedExecutionTargetAgent = (context: {
  visibility?: 'private' | 'public' | null;
  workspaceId?: string | null;
}): boolean => !!context.workspaceId && context.visibility !== 'private';

/**
 * Execution targets a shared (public Workspace) agent row may hold. `local`
 * means "the caller's own machine" and would send every member's requests to
 * one person's computer, so it is never shared.
 */
export const SHARED_EXECUTION_TARGETS = ['auto', 'device', 'none', 'sandbox'] as const;

export type SharedExecutionTarget = (typeof SHARED_EXECUTION_TARGETS)[number];

export const isSharedExecutionTarget = (
  target: DeviceExecutionTarget | undefined,
): target is SharedExecutionTarget =>
  !!target && (SHARED_EXECUTION_TARGETS as readonly string[]).includes(target);

type AgentDeviceOverrideInput = Pick<
  LobeAgentAgencyConfig,
  'boundDeviceId' | 'executionTarget' | 'localSandbox' | 'localSandboxNetwork'
> & { scope?: 'self' };

export interface ApplicableDeviceOverrideContext {
  selectionPolicy?: LobeAgentAgencyConfig['executionTargetSelectionPolicy'];
  visibility?: 'private' | 'public' | null;
  workspaceId?: string | null;
}

/**
 * The per-user device override that applies to this agent, or `undefined`.
 * On a public Workspace Agent only an explicit "Only me" pick applies, and
 * never while admins have fixed the shared target. Callers that inspect the
 * override directly must go through this so they agree with
 * {@link resolveAgentAgencyConfig}.
 */
export const applicableAgentDeviceOverride = <
  T extends { executionTarget?: DeviceExecutionTarget; scope?: 'self' },
>(
  override: T | null | undefined,
  context: ApplicableDeviceOverrideContext,
): T | undefined => {
  if (!override) return undefined;
  if (!isSharedExecutionTargetAgent(context)) return override;
  if (context.selectionPolicy === 'fixed') return undefined;
  return override.scope === 'self' && override.executionTarget !== undefined ? override : undefined;
};

/**
 * Resolve an Agent's effective agency config in its ownership context.
 *
 * - Public Workspace Agent: everyone runs on the shared row unless they chose
 *   "Only me" ({@link applicableAgentDeviceOverride}). Managers get the stored
 *   selection policy stripped; members keep it so `fixed` still locks them.
 * - Private Workspace Agent: the owner's own override merges over the row and
 *   the stored policy waits for publication, so it is stripped.
 * - Personal agent: the row as-is.
 */
export const resolveAgentAgencyConfig = (
  agencyConfig: LobeAgentAgencyConfig | null | undefined,
  override: AgentDeviceOverrideInput | null | undefined,
  context: AgentAgencyConfigContext,
): LobeAgentAgencyConfig | undefined => {
  const base = normalizeAgencyConfigHeterogeneousProvider(agencyConfig);
  const applicable = context.workspaceId
    ? applicableAgentDeviceOverride(override, {
        ...context,
        selectionPolicy: base?.executionTargetSelectionPolicy,
      })
    : undefined;
  const merged = applyAgencyConfigOverride(base, applicable);

  if (isSharedExecutionTargetAgent(context) && context.canManage !== true) return merged;
  if (!merged?.executionTargetSelectionPolicy && !merged?.workingDirectorySelectionPolicy)
    return merged;

  const {
    executionTargetSelectionPolicy: _policy,
    workingDirectorySelectionPolicy: _directoryPolicy,
    ...ownerConfig
  } = merged;
  return ownerConfig;
};

/**
 * Apply per-device replacement semantics to a `workingDirByDevice` patch.
 *
 * Run after a config deep-merge. Only explicitly marked devices are complete
 * selections: omitted Git fields must not survive from the previous repository.
 * Unmarked entries retain legacy deep-merge semantics because older clients
 * send cached complete maps. Explicit `undefined` values still remove entries.
 *
 * Mutates `merged` in place (safe on an immer draft) and is a no-op when the
 * patch touches no device entries.
 */
export const applyWorkingDirByDevicePatch = (
  merged: { workingDirByDevice?: Record<string, unknown> } | null | undefined,
  patch: { workingDirByDevice?: Record<string, unknown> } | null | undefined,
  replaceDeviceIds: readonly string[] = [],
): void => {
  const incoming = patch?.workingDirByDevice;
  const target = merged?.workingDirByDevice;
  if (!incoming || !target) return;

  for (const key of Object.keys(incoming)) {
    if (incoming[key] === undefined) delete target[key];
    else if (replaceDeviceIds.includes(key)) target[key] = incoming[key];
  }
};

/** The variables a `heterogeneousProvider.env` patch removes: its keys set to `undefined`. */
export const getRemovedHeteroEnvKeys = (
  patch:
    | { heterogeneousProvider?: { env?: Record<string, string | undefined> } | null }
    | null
    | undefined,
): string[] => {
  const env = patch?.heterogeneousProvider?.env;
  return env ? Object.keys(env).filter((key) => env[key] === undefined) : [];
};

/**
 * Remove the environment variables a patch sets to `undefined`.
 *
 * Run after a config deep-merge, which reads both a missing key and an
 * `undefined` one as "leave it alone". Mutates `merged` in place.
 */
export const applyHeteroEnvRemovals = (
  merged:
    | { heterogeneousProvider?: { env?: Record<string, string | undefined> } | null }
    | null
    | undefined,
  patch: Parameters<typeof getRemovedHeteroEnvKeys>[0],
): void => {
  const env = merged?.heterogeneousProvider?.env;
  if (!env) return;
  for (const key of getRemovedHeteroEnvKeys(patch)) delete env[key];
};

/**
 * Replace each stashed driver snapshot present in `patch.savedHeterogeneousProviders` atomically.
 *
 * Run after a config deep-merge so keys omitted from the newly stashed provider snapshot (such as
 * deleted environment variables, credentials, or routing overrides) do not survive from an older
 * snapshot saved for the same driver. Mutates `merged` in place (safe on an immer draft).
 */
export const applySavedHeterogeneousProvidersPatch = (
  merged:
    { savedHeterogeneousProviders?: Partial<Record<string, unknown>> | null } | null | undefined,
  patch:
    { savedHeterogeneousProviders?: Partial<Record<string, unknown>> | null } | null | undefined,
): void => {
  const incoming = patch?.savedHeterogeneousProviders;
  const target = merged?.savedHeterogeneousProviders;
  if (!incoming || !target) return;

  for (const key of Object.keys(incoming)) {
    const snapshot = incoming[key];
    if (snapshot === undefined || snapshot === null) {
      delete target[key];
    } else {
      target[key] = snapshot;
    }
  }
};
