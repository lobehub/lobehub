import { z } from 'zod';

export const INBOUND_WEBHOOK_KINDS = ['mcp_events', 'generic'] as const;
export type InboundWebhookKind = (typeof INBOUND_WEBHOOK_KINDS)[number];

/**
 * Why the plan lets no more webhooks be created: it has none at all (`plan_unavailable`), or as many
 * as it allows exist (`plan_limit_reached`). All kinds count together. Only a deployment that sets
 * limits reports one.
 */
export interface InboundWebhookPlanLimit {
  code: 'plan_limit_reached' | 'plan_unavailable';
  limit: number;
  /** Whose limit it is: one person's in the scope, or the whole workspace's. */
  scope: 'user' | 'workspace';
}

export const INBOUND_WEBHOOK_STATUSES = [
  'pending',
  'active',
  'error',
  'terminated',
  'deleting',
  'paused', // generic：用户停用；投递被拒绝，不唤醒
] as const;
export type InboundWebhookStatus = (typeof INBOUND_WEBHOOK_STATUSES)[number];

/** `last_error` 的取值。UI 按它映射可读文案，新增取值必须登记到契约。 */
export const INBOUND_WEBHOOK_ERRORS = [
  'auth', // 连接器凭证失效，需要重新连接
  'connection_refused', // 以下六个是 server 报告的、向我们投递失败的类别（SEP 的 lastError）
  'timeout',
  'tls_error',
  'http_4xx',
  'http_5xx',
  'challenge_failed',
  'delivery_suspended', // server 已暂停投递
  'wake_cap', // 触发过于频繁，超过每小时限额
  'insufficient_budget', // 额度不足，无法运行 agent
  'access_revoked', // server 终止订阅：权限被撤销
  'event_unavailable', // server 终止订阅：事件类型被移除或不兼容变更
  'server_unreachable', // 检查 / 续订时连不上 MCP server
  'channel_unavailable', // 运行结果发不进目标 Channel：Agent 或创建人已不在其中、Agent 被静音、Channel 已归档或删除
  'unknown',
] as const;
export type InboundWebhookError = (typeof INBOUND_WEBHOOK_ERRORS)[number];

/** Errors a newly accepted event proves have recovered; excludes auth and agent execution failures. */
export const INBOUND_WEBHOOK_DELIVERY_ERRORS = [
  'connection_refused',
  'timeout',
  'tls_error',
  'http_4xx',
  'http_5xx',
  'challenge_failed',
  'delivery_suspended',
] as const satisfies readonly InboundWebhookError[];

/** Errors a run that starts proves have recovered: the hourly window reopened, or credits came back. */
export const INBOUND_WEBHOOK_RUN_ERRORS = [
  'wake_cap',
  'insufficient_budget',
] as const satisfies readonly InboundWebhookError[];

/**
 * A Channel the run's final answer is posted to, as the Agent's message, instead of staying in a
 * Topic of its own. `threadId` names a Thread of that Channel (`cht_…`); absent, the main timeline.
 * The run itself still works in a Topic; only its answer reaches the Channel.
 */
export interface InboundWebhookChannelDelivery {
  channelId: string;
  threadId?: string;
}

/** Maximum Layer 2 Channel routes per webhook (keeps prompt context bounded). */
export const MAX_INBOUND_WEBHOOK_ROUTES = 20;
/** Maximum conditional (`if / else-if`) branches per webhook (matches legacy 20-route cap). */
export const MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES = MAX_INBOUND_WEBHOOK_ROUTES;
/** Maximum ordered `if / else-if / else` delivery branches per webhook (20 conditional + 1 trailing `else`). */
export const MAX_INBOUND_WEBHOOK_BRANCHES = MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES + 1;
/** Maximum parallel Channel/Thread targets inside a single delivery branch. */
export const MAX_INBOUND_WEBHOOK_BRANCH_TARGETS = 20;
/** Maximum length of a branch's matching condition. */
export const WEBHOOK_BRANCH_CONDITION_MAX = 4000;
/** Maximum length of a single route's or target's formatting instructions. */
export const WEBHOOK_ROUTE_INSTRUCTIONS_MAX = 4000;
/** Sentinel channelId accepted on create or route/branch upsert to target the Agent's direct Channel. */
export const INBOUND_WEBHOOK_DIRECT_CHANNEL = 'direct' as const;
/** Stable synthetic route id used when projecting a legacy single-target `config.delivery`. */
export const LEGACY_DELIVERY_ROUTE_ID = 'rt_delivery' as const;
/** Default stable branch id for the trailing `else` ("otherwise") branch. */
export const DEFAULT_WEBHOOK_ELSE_BRANCH_ID = 'br_else' as const;

/**
 * One parallel Channel/Thread destination inside a delivery branch. Each target in a branch may
 * optionally carry its own formatting instructions; when omitted or blank, it posts the run's
 * shared webhook task output.
 */
export interface InboundWebhookBranchTarget {
  channelId: string;
  /** Stable target id (`tg_…` or migrated `rt_…`), unique within its branch. */
  id: string;
  /** Optional Channel-specific formatting/content instructions for this destination. */
  instructions?: string;
  threadId?: string;
}

export interface InboundWebhookBranchTargetInput {
  /** Real Channel id (`chn_…`), or `'direct'` to open/target the Agent's direct Channel. */
  channelId: string;
  id?: string;
  /** Optional Channel-specific formatting/content instructions; omit or blank to use shared output. */
  instructions?: string;
  threadId?: string;
}

export interface InboundWebhookBranchTargetItem {
  channelId: string;
  channelTitle: string | null;
  id: string;
  /** Empty when using the webhook's main task output. */
  instructions: string;
  /** True when the target is the caller's 1-on-1 direct Channel with this Agent. */
  isDirect?: boolean;
  projectId: string | null;
  threadId: string | null;
  threadTitle: string | null;
}

/**
 * One branch in a generic webhook's ordered `if / else-if / else` piecewise routing chain.
 *
 * Incoming events evaluate enabled branches top-to-bottom and enter ONLY the first matching
 * branch. Inside that branch, delivery fans out in parallel to all `targets` (`[]` = silent ignore).
 * The trailing branch (`fallback: true`) has no `condition` and catches everything unmatched above.
 */
export interface InboundWebhookBranch {
  /** Matching condition for `if` / `else-if` branches; omitted on the trailing `fallback` branch. */
  condition?: string;
  /** Active by default (`undefined` or `true`); `false` skips this branch during evaluation. */
  enabled?: boolean;
  /** True only on the trailing `else` ("otherwise") branch. */
  fallback?: boolean;
  /** Stable branch id (`br_…` or migrated `rt_…`), unique within the webhook. */
  id: string;
  /** Parallel Channel/Thread destinations notified when this branch matches (`[]` = silent ignore). */
  targets: InboundWebhookBranchTarget[];
}

export interface InboundWebhookBranchInput {
  condition?: string;
  enabled?: boolean;
  fallback?: boolean;
  id?: string;
  targets: InboundWebhookBranchTargetInput[];
}

export interface InboundWebhookBranchItem {
  /** Empty string on the trailing `fallback` branch. */
  condition: string;
  enabled: boolean;
  fallback?: boolean;
  /** Active targets on this branch hidden because the viewer is not in their Channel. */
  hiddenTargetCount?: number;
  id: string;
  targets: InboundWebhookBranchTargetItem[];
}

/**
 * Channel delivery target on a generic webhook. One webhook may hold many targets (its Agent's
 * direct Channel, group Channels, or Threads), each optionally with its own screening and
 * formatting instructions. Blank instructions deliver on every call unless this is a fallback.
 */
export interface InboundWebhookChannelRoute {
  channelId: string;
  /** Active by default (`undefined` or `true`); `false` pauses this route alone. */
  enabled?: boolean;
  /** Deliver only when no enabled conditional route matches the event. */
  fallback?: boolean;
  /** Stable route id (`rt_…`), unique within the webhook; used as the delivery whitelist key. */
  id: string;
  /** Screening criteria and formatting instructions for a conditional route. */
  instructions?: string;
  threadId?: string;
}

/** Input when adding or updating a Channel route on a webhook. */
export interface InboundWebhookChannelRouteInput {
  /** Real Channel id (`chn_…`), or `'direct'` to open/target the Agent's direct Channel. */
  channelId: string;
  enabled?: boolean;
  fallback?: boolean;
  /** Existing route id to update; omitted upserts by `(channelId, threadId)`. */
  id?: string;
  /** Omit both rule fields to keep the existing rule. Explicit blank restores every call. */
  instructions?: string;
  threadId?: string;
}

/**
 * Projected Channel route returned by list/get APIs. Channel/Thread titles and direct-channel
 * markers are populated only when the caller is a member of that Channel, keeping private
 * Channels hidden.
 */
export interface InboundWebhookRouteItem {
  channelId: string;
  channelTitle: string | null;
  enabled: boolean;
  fallback?: boolean;
  id: string;
  /** Empty for both always and fallback routes. */
  instructions: string;
  /** True when the target is the caller's 1-on-1 direct Channel with this Agent. */
  isDirect?: boolean;
  projectId: string | null;
  threadId: string | null;
  threadTitle: string | null;
}

export const webhookRouteMode = (
  route: Pick<InboundWebhookChannelRoute, 'fallback' | 'instructions'>,
): 'always' | 'conditional' | 'fallback' =>
  route.fallback ? 'fallback' : route.instructions?.trim() ? 'conditional' : 'always';

/** Active Channel routes on a webhook config (enabled !== false). */
export const activeWebhookRoutes = (config: {
  routes?: readonly InboundWebhookChannelRoute[];
}): InboundWebhookChannelRoute[] =>
  (config.routes ?? []).filter((route) => route.enabled !== false);

/**
 * Normalize a generic webhook's legacy single-target `delivery` and `routes` into one unified list.
 *
 * - Only `routes`: returned as-is.
 * - Only legacy `delivery`: projected as one enabled unconditional route (`rt_delivery`).
 * - Both `delivery` and `routes`: if `delivery` duplicates a route target it is dropped; otherwise
 *   it is appended as paused when any explicit route is active (preserving prior active-route
 *   precedence without unexpectedly resuming posts), or enabled when all explicit routes are paused.
 */
export const normalizeGenericWebhookRoutes = (
  config: Pick<GenericWebhookConfig, 'delivery' | 'routes'>,
): InboundWebhookChannelRoute[] => {
  const routes = [...(config.routes ?? [])];
  const { delivery } = config;
  if (!delivery || routes.length >= MAX_INBOUND_WEBHOOK_ROUTES) return routes;

  const sameTarget = (route: InboundWebhookChannelRoute) =>
    route.channelId === delivery.channelId &&
    (route.threadId ?? undefined) === (delivery.threadId ?? undefined);
  if (routes.some(sameTarget)) return routes;

  const hasActiveExplicitRoute = routes.some((route) => route.enabled !== false);
  routes.push({
    channelId: delivery.channelId,
    ...(hasActiveExplicitRoute ? { enabled: false } : {}),
    id: LEGACY_DELIVERY_ROUTE_ID,
    ...(delivery.threadId ? { threadId: delivery.threadId } : {}),
  });
  return routes;
};

const sameTargetDest = (
  a: Pick<InboundWebhookChannelDelivery, 'channelId' | 'threadId'>,
  b: Pick<InboundWebhookChannelDelivery, 'channelId' | 'threadId'>,
) => a.channelId === b.channelId && (a.threadId ?? undefined) === (b.threadId ?? undefined);

const dedupeBranchTargets = (
  targets: readonly InboundWebhookBranchTarget[],
): InboundWebhookBranchTarget[] => {
  const out: InboundWebhookBranchTarget[] = [];
  for (const target of targets) {
    if (out.some((other) => sameTargetDest(other, target))) continue;
    const instructions = target.instructions?.trim();
    out.push({
      channelId: target.channelId,
      id: target.id,
      ...(instructions ? { instructions } : {}),
      ...(target.threadId ? { threadId: target.threadId } : {}),
    });
  }
  return out;
};

/**
 * Normalize a generic webhook's `branches`, legacy `routes`, and legacy `delivery` into one
 * canonical ordered `if / else-if / else` branch list, always ending with exactly one `fallback`
 * ("otherwise") branch.
 */
export const normalizeGenericWebhookBranches = (
  config: Pick<GenericWebhookConfig, 'branches' | 'delivery' | 'routes'>,
): InboundWebhookBranch[] => {
  if (config.branches !== undefined) {
    const conditionals: InboundWebhookBranch[] = [];
    let elseBranch: InboundWebhookBranch | undefined;
    for (const branch of config.branches) {
      const targets = dedupeBranchTargets(branch.targets);
      if (branch.fallback) {
        if (!elseBranch) {
          elseBranch = {
            ...(branch.enabled === false ? { enabled: false } : {}),
            fallback: true,
            id: branch.id || DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
            targets,
          };
        }
        continue;
      }
      const condition = branch.condition?.trim();
      if (!condition) continue;
      if (conditionals.length >= MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES) continue;
      conditionals.push({
        condition,
        ...(branch.enabled === false ? { enabled: false } : {}),
        id: branch.id,
        targets,
      });
    }
    return [
      ...conditionals,
      elseBranch ?? {
        fallback: true,
        id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: [],
      },
    ];
  }

  const routes = normalizeGenericWebhookRoutes(config);
  const conditionalRoutes = routes.filter((r) => webhookRouteMode(r) === 'conditional');
  const fallbackRoutes = routes.filter((r) => webhookRouteMode(r) === 'fallback');
  const alwaysRoutes = routes.filter((r) => webhookRouteMode(r) === 'always');
  const activeAlwaysTargets: InboundWebhookBranchTarget[] = alwaysRoutes
    .filter((r) => r.enabled !== false)
    .map((r) => ({
      channelId: r.channelId,
      id: r.id,
      ...(r.threadId ? { threadId: r.threadId } : {}),
    }));

  const conditionals: InboundWebhookBranch[] = conditionalRoutes.map((route) => ({
    condition: route.instructions!.trim(),
    ...(route.enabled === false ? { enabled: false } : {}),
    id: route.id,
    targets: dedupeBranchTargets([
      {
        channelId: route.channelId,
        id: route.id,
        ...(route.threadId ? { threadId: route.threadId } : {}),
      },
      ...activeAlwaysTargets,
    ]),
  }));

  // Preserve legacy `config.delivery` whenever all explicit routes are paused and no enabled
  // equivalent `fallback`/`always` route was materialized by `normalizeGenericWebhookRoutes`.
  const omittedLegacyDelivery =
    config.delivery &&
    activeWebhookRoutes(config).length === 0 &&
    !fallbackRoutes.some((r) => r.enabled !== false && sameTargetDest(r, config.delivery!)) &&
    !alwaysRoutes.some((r) => r.enabled !== false && sameTargetDest(r, config.delivery!))
      ? config.delivery
      : undefined;

  const elseCandidates: InboundWebhookChannelRoute[] = [
    ...fallbackRoutes,
    ...alwaysRoutes,
    ...(omittedLegacyDelivery
      ? [
          {
            channelId: omittedLegacyDelivery.channelId,
            id: LEGACY_DELIVERY_ROUTE_ID,
            ...(omittedLegacyDelivery.threadId ? { threadId: omittedLegacyDelivery.threadId } : {}),
          },
        ]
      : []),
  ];

  const anyElseEnabled = elseCandidates.some((r) => r.enabled !== false);
  const chosenElseRoutes = anyElseEnabled
    ? elseCandidates.filter((r) => r.enabled !== false)
    : elseCandidates;
  const elseTargets = dedupeBranchTargets(
    chosenElseRoutes.map((r) => ({
      channelId: r.channelId,
      id: r.id,
      ...(r.threadId ? { threadId: r.threadId } : {}),
    })),
  );
  const elseId =
    chosenElseRoutes.length === 1 &&
    chosenElseRoutes[0].id !== LEGACY_DELIVERY_ROUTE_ID &&
    !conditionals.some((b) => b.id === chosenElseRoutes[0].id)
      ? chosenElseRoutes[0].id
      : DEFAULT_WEBHOOK_ELSE_BRANCH_ID;

  return [
    ...conditionals,
    {
      ...(elseCandidates.length > 0 && !anyElseEnabled ? { enabled: false } : {}),
      fallback: true,
      id: elseId,
      targets: elseTargets,
    },
  ];
};

/**
 * Project normalized `branches` into legacy flat `InboundWebhookChannelRoute[]` for callers that
 * still read `routes`.
 */
export const flattenWebhookBranchesToRoutes = (
  branches: readonly InboundWebhookBranch[],
): InboundWebhookChannelRoute[] => {
  const out: InboundWebhookChannelRoute[] = [];
  for (const branch of branches) {
    for (const target of branch.targets) {
      const targetInstructions = target.instructions?.trim();
      const combinedInstructions = branch.fallback
        ? targetInstructions
        : [branch.condition?.trim(), targetInstructions].filter(Boolean).join('\n');
      out.push({
        channelId: target.channelId,
        ...(branch.enabled === false ? { enabled: false } : {}),
        ...(branch.fallback && !targetInstructions ? { fallback: true } : {}),
        id: branch.targets.length === 1 && !branch.fallback ? branch.id : target.id,
        ...(combinedInstructions ? { instructions: combinedInstructions } : {}),
        ...(target.threadId ? { threadId: target.threadId } : {}),
      });
    }
  }
  return out;
};

/**
 * Resolved runtime delivery strategy for a webhook wake:
 * - `topic`: keep the run in its Topic only (no active Channel targets).
 * - `direct`: single unconditional Channel target without custom target formatting — uses the zero-extra-turn `onComplete` post hook.
 * - `branches`: ordered `if / else-if / else` branches or multi-target / custom-formatted delivery — uses the whitelisted `deliverToRoute` tool.
 */
export type WebhookDeliveryPlan =
  | { kind: 'topic' }
  | { delivery: InboundWebhookChannelDelivery; kind: 'direct' }
  | { branches: InboundWebhookBranch[]; kind: 'branches' };

/**
 * Snapshot of a webhook run's delivery mode recorded on `signal_decisions.metadata.extra` at wake
 * time so historical call outcomes remain accurate even if the webhook's routes are edited later.
 */
export const INBOUND_WEBHOOK_DELIVERY_PLAN_SNAPSHOTS = [
  'topic',
  'direct',
  'routes_always',
  'routes_conditional',
  'routes_fallback',
] as const;
export type InboundWebhookDeliveryPlanSnapshot =
  (typeof INBOUND_WEBHOOK_DELIVERY_PLAN_SNAPSHOTS)[number];

export const snapshotWebhookDeliveryPlan = (
  plan: WebhookDeliveryPlan,
): InboundWebhookDeliveryPlanSnapshot => {
  if (plan.kind === 'topic') return 'topic';
  if (plan.kind === 'direct') return 'direct';
  if (plan.branches.some((branch) => !branch.fallback)) {
    const elseBranch = plan.branches.find((branch) => branch.fallback);
    return elseBranch && elseBranch.targets.length > 0 ? 'routes_fallback' : 'routes_conditional';
  }
  return 'routes_always';
};

export const resolveWebhookDeliveryPlan = (
  row:
    | {
        config: Pick<GenericWebhookConfig, 'branches' | 'delivery' | 'routes'>;
        kind: 'generic';
      }
    | { config: Pick<McpEventsWebhookConfig, 'delivery'>; kind: 'mcp_events' },
): WebhookDeliveryPlan => {
  if (row.kind === 'mcp_events') {
    return row.config.delivery
      ? { delivery: row.config.delivery, kind: 'direct' }
      : { kind: 'topic' };
  }
  const normalized = normalizeGenericWebhookBranches(row.config);
  const activeConditionals = normalized.filter((b) => !b.fallback && b.enabled !== false);
  const rawElse = normalized.find((b) => b.fallback);
  const effectiveElse: InboundWebhookBranch = {
    fallback: true,
    id: rawElse?.id ?? DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
    targets: rawElse && rawElse.enabled !== false ? rawElse.targets : [],
  };
  const activeBranches = [...activeConditionals, effectiveElse];
  const totalTargets = activeBranches.reduce((sum, b) => sum + b.targets.length, 0);
  if (totalTargets === 0) {
    return { kind: 'topic' };
  }
  if (
    activeConditionals.length === 0 &&
    effectiveElse.targets.length === 1 &&
    !effectiveElse.targets[0].instructions?.trim()
  ) {
    const [only] = effectiveElse.targets;
    return {
      delivery: {
        channelId: only.channelId,
        ...(only.threadId ? { threadId: only.threadId } : {}),
      },
      kind: 'direct',
    };
  }
  return { branches: activeBranches, kind: 'branches' };
};

export interface McpEventsWebhookConfig {
  arguments: Record<string, unknown>;
  /** The Channel or Thread where each event’s result is posted. */
  delivery?: InboundWebhookChannelDelivery;
  eventName: string;
  /**
   * The connector account (`connector_links.id`) the subscription was made with. The server knows
   * it by that identity, so renewal and unsubscribe must use the same account. Absent for a
   * connector without accounts.
   */
  linkId?: string;
}

export interface McpEventsWebhookState {
  cursor?: string | null;
  deliveryStatus?: {
    active?: boolean;
    failedSince?: string;
    lastDeliveryAt?: string;
    lastError?: string | null;
    retryAfterMs?: number;
    throttled?: boolean;
  };
  refreshBefore?: string | null; // null = 永不过期
  remoteSubscriptionId?: string;
  truncated?: boolean;
}

/** How a generic webhook picks the Topic each call runs in, unless the caller names a thread. */
export const GENERIC_WEBHOOK_TOPIC_MODES = ['new', 'reuse'] as const;
export type GenericWebhookTopicMode = (typeof GENERIC_WEBHOOK_TOPIC_MODES)[number];

/** A generic webhook's fixed identifier: lowercase letters, digits and dashes. */
export const GENERIC_WEBHOOK_IDENTIFIER_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
/** What a webhook is known as when its name gives no identifier. */
export const GENERIC_WEBHOOK_DEFAULT_IDENTIFIER = 'webhook';
const GENERIC_WEBHOOK_IDENTIFIER_MAX = 48;

/**
 * The identifier a webhook gets from its name at creation: lowercase ASCII words joined by
 * dashes, at most 48 characters; a name with none (e.g. all CJK) gives `webhook`.
 */
export const genericWebhookIdentifierFromName = (name: string | null | undefined): string => {
  const slug = (name ?? '')
    .normalize('NFKD')
    // Accents come apart into combining marks; drop them so `é` reads as `e`.
    .replaceAll(/\p{M}+/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
    .replaceAll(/-+$/g, '');
  return slug || GENERIC_WEBHOOK_DEFAULT_IDENTIFIER;
};

/**
 * `base`, or `base-2`, `base-3`… when the agent already has a webhook known by it, so two of an
 * agent's webhooks (two "CI alerts", or two CJK names that both give `webhook`) never share one.
 */
export const uniqueGenericWebhookIdentifier = (base: string, taken: ReadonlySet<string>) => {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, GENERIC_WEBHOOK_IDENTIFIER_MAX - suffix.length).replaceAll(/-+$/g, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
};

/**
 * The identifier a webhook is known by. One made before identifiers existed has none stored and
 * goes by `webhook-` and the start of its id, so it stays distinct and never changes either.
 */
export const genericWebhookIdentifierOf = (row: {
  config: { identifier?: string };
  id: string;
}): string =>
  row.config.identifier ?? `${GENERIC_WEBHOOK_DEFAULT_IDENTIFIER}-${row.id.slice(0, 8)}`;

/** Longest caller-supplied thread key (`?thread=` / `X-Thread-Key`). */
export const GENERIC_WEBHOOK_THREAD_KEY_MAX = 200;

export interface GenericWebhookConfig {
  /** Approve required tools as in auto-run. Tools marked `always` still require intervention. */
  autoApprove: boolean;
  /**
   * Ordered `if / else-if / else` delivery branches. Each branch matches a condition (except the
   * trailing `fallback: true` branch) and delivers in parallel to `0..N` Channel/Thread targets,
   * each optionally with its own formatting instructions.
   */
  branches?: InboundWebhookBranch[];
  /** Post the run's answer here when there are no active routes. */
  delivery?: InboundWebhookChannelDelivery;
  /**
   * How the Agent knows this webhook (`<webhookEvent identifier=…>`), made from the name when it
   * is created and never changed after, so renaming it for people does not change what the
   * Agent's instructions refer to. Unique among the agent's webhooks. Absent on webhooks made
   * before it existed: see `genericWebhookIdentifierOf`.
   */
  identifier?: string;
  /**
   * Legacy Channel delivery targets (normalized into `branches` at runtime).
   */
  routes?: InboundWebhookChannelRoute[];
  /**
   * `reuse` only: an existing Topic of the agent, picked by the creator, that every call without a
   * thread continues. Absent: a Topic of the webhook's own, made on the first call. Kept in the
   * config, not in `topic_id`, whose cascade would delete the webhook with the Topic.
   */
  topicId?: string;
  topicMode: GenericWebhookTopicMode;
}

/** Generic webhooks keep no runtime state. */
export type GenericWebhookState = Record<string, never>;

export type McpEventsWebhookVerification = { scheme: 'standard_webhooks' };
/**
 * The key travels as `Authorization: Bearer <key>`, or as `?key=<key>` for a sender that only takes
 * a URL; there is no signature. The header, when sent, is the only key read.
 */
export type GenericWebhookVerification = { scheme: 'bearer_token' };
export type InboundWebhookVerification = McpEventsWebhookVerification | GenericWebhookVerification;

export interface McpEventsWebhookSource {
  arguments: Record<string, unknown>;
  delivery?: InboundWebhookChannelDelivery;
  eventName: string;
  kind: 'mcp_events';
}
export interface GenericWebhookSource extends Omit<GenericWebhookConfig, 'branches' | 'routes'> {
  kind: 'generic';
}
export type InboundWebhookSource = McpEventsWebhookSource | GenericWebhookSource;

/**
 * A generic webhook with its key, as `create` and `rotateToken` return it: the only time the key
 * is shown. It is stored encrypted and no other call returns it.
 */
/** An explicit choice of the default direct Channel, an exact target, or Topic only. */
export type InboundWebhookDeliverySelection = 'direct' | InboundWebhookChannelDelivery | null;

export interface InboundWebhookDeliveryTargets {
  available: boolean;
  channels: Array<{
    channelId: string;
    threads: Array<{ threadId: string; title: string | null }>;
    title: string;
  }>;
  /** Missing when unavailable; a null id represents a direct Channel that can be opened on save. */
  directChannel: { channelId: string | null; title: string | null } | null;
}

export interface InboundWebhookItemWithSecret {
  item: InboundWebhookItem;
  secret: string;
}

/** 设置页列表与 `check` 返回的行。不含 secret，不含 state 原文。时间一律是 ISO 字符串。 */
export interface InboundWebhookItem {
  agent: {
    avatar: string | null;
    backgroundColor: string | null;
    id: string;
    title: string | null;
  } | null;
  /**
   * Ordered `if / else-if / else` delivery branches visible to the caller, ending with the
   * `fallback: true` ("otherwise") branch. Private Channel targets the caller is not a member of
   * are redacted into `hiddenTargetCount` / `hiddenRouteCount`.
   */
  branches?: InboundWebhookBranchItem[];
  /** 这个 kind 是否支持手动检查（mcp_events 为 true，generic 为 false） */
  canCheck: boolean;
  /**
   * Whether the current user may change what the webhook runs, send a test, get a new URL or see
   * it. Runs execute as the creator, so only the creator, and only while they can see the agent.
   */
  canConfigure: boolean;
  /** 当前用户能否删除 / 检查这一行 */
  canManage: boolean;
  /**
   * The Channel (and Thread) run results are posted to, for a row with `delivery`. Null when the
   * row has none, or the caller cannot see that Channel (then only `source.delivery` says one is
   * set).
   */
  channel: {
    id: string;
    isDirect?: boolean;
    /** A project's Channel opens inside its project. */
    projectId: string | null;
    threadId: string | null;
    threadTitle: string | null;
    title: string | null;
  } | null;
  connector: {
    /** Set when the connector is owned by an agent rather than the user (`user_connectors.agent_id`). */
    agentId: string | null;
    avatar: string | null;
    id: string;
    identifier: string;
    name: string;
  } | null;
  createdAt: string;
  creatorId: string;
  /** generic 的调用 URL（不含密钥，固定不变）；看不到 agent 时与其他 kind 一样为 null */
  endpoint: string | null;
  /** mcp_events：server 授予的到期时间；null = 永不过期 */
  expiresAt: string | null;
  /**
   * How many active routes are missing from `routes` because the current user is not in their
   * Channel. Only the number is told, never which Channels. Absent when there are none, or when
   * the user cannot see the agent.
   */
  hiddenRouteCount?: number;
  id: string;
  /**
   * How the Agent knows it, fixed for the row's life: a custom webhook's identifier, or an MCP
   * Events subscription's event. `name` is for people and can change freely.
   */
  identifier: string;
  instructions: string | null;
  kind: InboundWebhookKind;
  lastDeliveryAt: string | null;
  lastError: InboundWebhookError | null;
  name: string | null;
  /**
   * Routes are visible with the agent and destination Channel. The creator can also manage
   * routes whose Channel is no longer visible, without receiving its title or thread content.
   */
  routes?: InboundWebhookRouteItem[];
  source: InboundWebhookSource;
  /** 列表不返回 pending 与 deleting 的行 */
  status: 'active' | 'error' | 'terminated' | 'paused';
  topic: { id: string; title: string | null } | null;
}

export const InboundWebhookChannelDeliverySchema = z
  .object({
    channelId: z.string().min(1),
    threadId: z.string().min(1).optional(),
  })
  .strict();

export const InboundWebhookChannelRouteSchema = z
  .object({
    channelId: z.string().min(1),
    enabled: z.boolean().optional(),
    fallback: z.boolean().optional(),
    id: z.string().min(1).max(64),
    instructions: z.string().max(WEBHOOK_ROUTE_INSTRUCTIONS_MAX).optional(),
    threadId: z.string().min(1).optional(),
  })
  .strict()
  .refine((route) => !route.fallback || !route.instructions?.trim());

export const InboundWebhookChannelRouteInputSchema = z
  .object({
    channelId: z.string().min(1),
    enabled: z.boolean().optional(),
    fallback: z.boolean().optional(),
    id: z.string().min(1).max(64).optional(),
    instructions: z.string().trim().max(WEBHOOK_ROUTE_INSTRUCTIONS_MAX).optional(),
    threadId: z.string().min(1).optional(),
  })
  .strict()
  .refine((route) => !route.fallback || !route.instructions);

const hasUniqueBranchTargets = (
  targets: ReadonlyArray<{ channelId: string; threadId?: string }>,
): boolean => {
  const keys = new Set<string>();
  for (const target of targets) {
    const key = target.threadId ? `${target.channelId}:${target.threadId}` : target.channelId;
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
};

export const InboundWebhookBranchTargetSchema = z
  .object({
    channelId: z.string().min(1),
    id: z.string().min(1).max(64),
    instructions: z.string().max(WEBHOOK_ROUTE_INSTRUCTIONS_MAX).optional(),
    threadId: z.string().min(1).optional(),
  })
  .strict();

export const InboundWebhookBranchTargetInputSchema = z
  .object({
    channelId: z.string().min(1),
    id: z.string().min(1).max(64).optional(),
    instructions: z.string().trim().max(WEBHOOK_ROUTE_INSTRUCTIONS_MAX).optional(),
    threadId: z.string().min(1).optional(),
  })
  .strict();

export const InboundWebhookBranchSchema = z
  .object({
    condition: z.string().max(WEBHOOK_BRANCH_CONDITION_MAX).optional(),
    enabled: z.boolean().optional(),
    fallback: z.boolean().optional(),
    id: z.string().min(1).max(64),
    targets: z.array(InboundWebhookBranchTargetSchema).max(MAX_INBOUND_WEBHOOK_BRANCH_TARGETS),
  })
  .strict()
  .refine((branch) => (branch.fallback ? !branch.condition?.trim() : !!branch.condition?.trim()), {
    message: 'Conditional branches require a condition; the fallback branch cannot have one.',
  })
  .refine((branch) => hasUniqueBranchTargets(branch.targets), {
    message: 'Duplicate Channel or Thread target within the same branch.',
  });

export const InboundWebhookBranchInputSchema = z
  .object({
    condition: z.string().trim().max(WEBHOOK_BRANCH_CONDITION_MAX).optional(),
    enabled: z.boolean().optional(),
    fallback: z.boolean().optional(),
    id: z.string().min(1).max(64).optional(),
    targets: z.array(InboundWebhookBranchTargetInputSchema).max(MAX_INBOUND_WEBHOOK_BRANCH_TARGETS),
  })
  .strict()
  .refine((branch) => (branch.fallback ? !branch.condition : !!branch.condition), {
    message: 'Conditional branches require a condition; the fallback branch cannot have one.',
  })
  .refine((branch) => hasUniqueBranchTargets(branch.targets), {
    message: 'Duplicate Channel or Thread target within the same branch.',
  });

/** Validation stays beside domain types so the standalone database layer owns no protocol logic. */
export const McpEventsWebhookConfigSchema = z
  .object({
    arguments: z.record(z.string(), z.unknown()),
    delivery: InboundWebhookChannelDeliverySchema.optional(),
    eventName: z.string().min(1),
    linkId: z.string().min(1).optional(),
  })
  .strict();

export const McpEventsWebhookStateSchema = z
  .object({
    cursor: z.string().nullable().optional(),
    deliveryStatus: z
      .object({
        active: z.boolean().optional(),
        failedSince: z.string().optional(),
        lastDeliveryAt: z.string().optional(),
        lastError: z.string().nullable().optional(),
        retryAfterMs: z.number().nonnegative().optional(),
        throttled: z.boolean().optional(),
      })
      .optional(),
    refreshBefore: z.iso.datetime({ offset: true }).nullable().optional(),
    remoteSubscriptionId: z.string().optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

export const McpEventsWebhookVerificationSchema = z
  .object({
    scheme: z.literal('standard_webhooks'),
  })
  .strict();

export const GenericWebhookConfigSchema = z
  .object({
    autoApprove: z.boolean(),
    branches: z
      .array(InboundWebhookBranchSchema)
      .max(MAX_INBOUND_WEBHOOK_BRANCHES)
      .refine(
        (branches) =>
          branches.filter((b) => !b.fallback).length <= MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES &&
          branches.filter((b) => b.fallback).length <= 1,
        {
          message: `A webhook can have at most ${MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES} conditional branches and one fallback branch.`,
        },
      )
      .optional(),
    delivery: InboundWebhookChannelDeliverySchema.optional(),
    identifier: z.string().regex(GENERIC_WEBHOOK_IDENTIFIER_PATTERN).optional(),
    routes: z.array(InboundWebhookChannelRouteSchema).max(MAX_INBOUND_WEBHOOK_ROUTES).optional(),
    topicMode: z.enum(GENERIC_WEBHOOK_TOPIC_MODES),
    topicId: z.string().min(1).optional(),
  })
  .strict();

export const GenericWebhookStateSchema = z.object({}).strict();

export const GenericWebhookVerificationSchema = z
  .object({
    scheme: z.literal('bearer_token'),
  })
  .strict();

export type InboundWebhookConfig = McpEventsWebhookConfig | GenericWebhookConfig;
export type InboundWebhookState = McpEventsWebhookState | GenericWebhookState;

/** The kind-specific columns of a row, keyed by kind; the model narrows rows to one of these. */
export interface InboundWebhookDataByKind {
  generic: {
    config: GenericWebhookConfig;
    kind: 'generic';
    state: GenericWebhookState;
    verification: GenericWebhookVerification;
  };
  mcp_events: {
    config: McpEventsWebhookConfig;
    kind: 'mcp_events';
    state: McpEventsWebhookState;
    verification: McpEventsWebhookVerification;
  };
}
export type InboundWebhookData = InboundWebhookDataByKind[InboundWebhookKind];

/** Narrow a row (or view) to one kind, so that kind's config and state can be read. */
export const isInboundWebhookOfKind = <T extends { kind: string }, K extends T['kind']>(
  row: T,
  kind: K,
): row is Extract<T, { kind: K }> => row.kind === kind;

/** Per-kind schemas for the jsonb columns; partial updates are checked against these. */
export const INBOUND_WEBHOOK_KIND_SCHEMAS = {
  generic: {
    config: GenericWebhookConfigSchema,
    state: GenericWebhookStateSchema,
    verification: GenericWebhookVerificationSchema,
  },
  mcp_events: {
    config: McpEventsWebhookConfigSchema,
    state: McpEventsWebhookStateSchema,
    verification: McpEventsWebhookVerificationSchema,
  },
} as const satisfies Record<
  InboundWebhookKind,
  Record<'config' | 'state' | 'verification', z.ZodType>
>;

export const InboundWebhookDataSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mcp_events'),
    config: McpEventsWebhookConfigSchema,
    state: McpEventsWebhookStateSchema,
    verification: McpEventsWebhookVerificationSchema,
  }),
  z.object({
    kind: z.literal('generic'),
    config: GenericWebhookConfigSchema,
    state: GenericWebhookStateSchema,
    verification: GenericWebhookVerificationSchema,
  }),
]);

/** A Channel (or Thread) where a webhook-triggered run actually posted a message. */
export interface InboundWebhookDeliveredChannel {
  /** Null when the caller is not a member of this Channel (redacted). */
  channelId: string | null;
  /** Null when the caller is not a member of this Channel (redacted). */
  channelTitle: string | null;
  isDirect?: boolean;
  /** Real message id when visible; opaque client-only key when redacted. */
  messageId: string;
  projectId: string | null;
  threadId: string | null;
  threadTitle: string | null;
}

/** High-level Channel delivery outcome for a processed webhook call. */
export type InboundWebhookDeliveryOutcome = 'posted' | 'silent' | 'topic_only';

/** What happened to one delivery, as the webhook's delivery log shows it. */
export interface InboundWebhookDeliveryItem {
  /** Channels where this run posted messages; titles stay null when the caller is not a member. */
  deliveredTo?: InboundWebhookDeliveredChannel[];
  /** Delivery outcome for a processed run; null while pending, ignored, or failed. */
  deliveryOutcome?: InboundWebhookDeliveryOutcome | null;
  /** The Agent may still post more messages, even after the first receipt. */
  deliveryPending?: boolean;
  id: string;
  /** Payload is blanked by signal retention; the row and its outcome remain. */
  payloadPurged: boolean;
  /** Up to 300 characters of the delivered payload; null once purged. */
  preview: string | null;
  /** Why it was skipped, deferred or failed (`wake_cap`, `webhook_paused`, …); null when it woke the Agent. */
  reason: string | null;
  receivedAt: string;
  status: 'pending' | 'processed' | 'ignored' | 'failed';
  /** Sent from the management page rather than by a caller. */
  test: boolean;
  threadKey: string | null;
  topic: { id: string; title: string | null } | null;
}

export interface InboundWebhookDeliveryPage {
  items: InboundWebhookDeliveryItem[];
  /** Keyset position of the next page; absent on the last one. */
  nextCursor?: { createdAt: string; id: string };
}

/** One `inbound_webhooks` row, secret included; checked against the table in the schema package. */
export interface InboundWebhookRow {
  accessedAt: Date;
  agentId: string;
  config: InboundWebhookConfig;
  connectorId: string | null;
  createdAt: Date;
  dedupeKey: string | null;
  id: string;
  instructions: string | null;
  kind: InboundWebhookKind;
  lastDeliveryAt: Date | null;
  lastError: InboundWebhookError | null;
  maintenanceFailures: number;
  name: string | null;
  nextMaintenanceAt: Date | null;
  /** KeyVaults ciphertext; models leave it out of every read shape. */
  secret: string | null;
  state: InboundWebhookState;
  status: InboundWebhookStatus;
  topicId: string | null;
  updatedAt: Date;
  userId: string;
  verification: InboundWebhookVerification;
  wakeCount: number;
  wakeWindowStartedAt: Date;
  workspaceId: string | null;
}

/** What inserting an `inbound_webhooks` row takes; columns with a default are optional. */
export interface InboundWebhookInsert {
  accessedAt?: Date;
  agentId: string;
  config: InboundWebhookConfig;
  connectorId?: string | null;
  createdAt?: Date;
  dedupeKey?: string | null;
  id?: string;
  instructions?: string | null;
  kind: InboundWebhookKind;
  lastDeliveryAt?: Date | null;
  lastError?: InboundWebhookError | null;
  maintenanceFailures?: number;
  name?: string | null;
  nextMaintenanceAt?: Date | null;
  secret?: string | null;
  state?: InboundWebhookState;
  status?: InboundWebhookStatus;
  topicId?: string | null;
  updatedAt?: Date;
  userId: string;
  verification: InboundWebhookVerification;
  wakeCount?: number;
  wakeWindowStartedAt?: Date;
  workspaceId?: string | null;
}
