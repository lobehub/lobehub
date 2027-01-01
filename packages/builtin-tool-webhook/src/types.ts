import type {
  GenericWebhookTopicMode,
  InboundWebhookDeliveryItem,
  InboundWebhookError,
} from '@lobechat/types';

export const WebhookIdentifier = 'builtin-webhook';

export const WebhookApiName = {
  createWebhook: 'createWebhook',
  deleteWebhook: 'deleteWebhook',
  listWebhookCalls: 'listWebhookCalls',
  listWebhooks: 'listWebhooks',
  removeWebhookRoute: 'removeWebhookRoute',
  sendTestWebhook: 'sendTestWebhook',
  setWebhookRoute: 'setWebhookRoute',
  updateWebhook: 'updateWebhook',
} as const;

/** Where a Layer 2 route posts inside the current Channel conversation. */
export type WebhookRouteTarget = 'channel' | 'thread';

/** One Channel delivery target inside an `if / else-if / else` branch. */
export interface WebhookBranchTargetSummary {
  channelId: string;
  channelTitle: string | null;
  id: string;
  instructions: string;
  isDirect?: boolean;
  threadId: string | null;
  threadTitle: string | null;
}

/** One ordered `if / else-if / else` delivery branch shown to the model and result card. */
export interface WebhookBranchSummary {
  condition: string;
  enabled: boolean;
  fallback?: boolean;
  hiddenTargetCount?: number;
  id: string;
  targets: WebhookBranchTargetSummary[];
}

/** One Channel delivery target summary shown to the model and result card. */
export interface WebhookRouteSummary {
  channelId: string;
  channelTitle: string | null;
  enabled: boolean;
  fallback?: boolean;
  id: string;
  instructions: string;
  isDirect?: boolean;
  threadId: string | null;
  threadTitle: string | null;
}

/**
 * Where each run's final answer goes. `topic`: it stays in the run's own Topic. `channel`: it is
 * also posted to the main timeline of the Channel this conversation is in. `thread`: to the
 * Thread this conversation is in. Channel destinations exist only in a Channel run, and only for
 * the Channel (or Thread) the run is answering in.
 */
export type WebhookDeliverTo = 'channel' | 'thread' | 'topic';

/**
 * One custom webhook of the current agent, as the model and the result card see it. Never a key.
 * MCP Events subscriptions are not webhooks here: the MCP Events tool manages them.
 */
export interface WebhookSummary {
  /** The agent it runs; always the current agent for rows the tool returns. */
  agentId: string | null;
  /** The runs it starts approve tools without asking. */
  autoApprove: boolean;
  /** Ordered `if / else-if / else` delivery branches (each with parallel Channel targets). */
  branches?: WebhookBranchSummary[];
  /** Whether the current user may change what it runs, test it and issue its key. */
  canConfigure: boolean;
  /** Whether the current user may pause or delete it. */
  canManage: boolean;
  createdAt: string;
  /** The Channel (or Thread) each run's answer is posted to; null when it stays in a Topic. */
  deliversTo: {
    channelId: string;
    channelTitle: string | null;
    threadId: string | null;
    threadTitle: string | null;
  } | null;
  /** The fixed URL callers POST to (the key travels in a header, never here). */
  endpoint: string | null;
  /** Active routes left out of `routes` because the current user is not in their Channel. */
  hiddenRouteCount?: number;
  id: string;
  /**
   * How the agent knows it, fixed for its life: made from the name at creation and carried by
   * every wake message as `<webhookEvent identifier=…>`. Renaming never changes it.
   */
  identifier: string;
  instructions: string | null;
  lastDeliveryAt: string | null;
  lastError: InboundWebhookError | null;
  /** What people call it; free to rename. */
  name: string | null;
  /** Layer 2 Channel delivery routes on this webhook (fan-out to multiple Channels). */
  routes?: WebhookRouteSummary[];
  status: 'active' | 'error' | 'paused' | 'terminated';
  /** `new` = a new Topic per call, `reuse` = one shared Topic. */
  topicMode: GenericWebhookTopicMode;
}

// ── listWebhooks (never)
export interface ListWebhooksState {
  webhooks: WebhookSummary[];
}

// ── createWebhook (required)
export interface CreateWebhookArgs {
  autoApprove?: boolean;
  deliverTo?: WebhookDeliverTo;
  instructions?: string;
  name?: string;
  topicMode?: GenericWebhookTopicMode;
}

/** createWebhook / updateWebhook */
export interface WebhookState {
  webhook: WebhookSummary;
}

// ── updateWebhook (required)
export interface UpdateWebhookArgs {
  autoApprove?: boolean;
  deliverTo?: WebhookDeliverTo;
  instructions?: string;
  name?: string;
  paused?: boolean;
  topicMode?: GenericWebhookTopicMode;
  webhookId: string;
}

// ── setWebhookRoute / removeWebhookRoute (required)
export interface SetWebhookRouteArgs {
  /** Existing branch id (`br_…`) to attach this Channel/Thread onto in parallel, or update. */
  branchId?: string;
  /** Matching condition for an `if / else-if` branch (omit when using `fallback: true`). */
  condition?: string;
  enabled?: boolean;
  /** Attach this Channel/Thread to the trailing `else` ("otherwise") branch. */
  fallback?: boolean;
  instructions?: string;
  target?: WebhookRouteTarget;
  webhookId: string;
}

export interface RemoveWebhookRouteArgs {
  routeId?: string;
  target?: WebhookRouteTarget;
  webhookId: string;
}

export interface WebhookRouteState {
  route: WebhookRouteSummary;
  webhook: WebhookSummary;
}

// ── sendTestWebhook (required)
export interface WebhookIdArgs {
  webhookId: string;
}
export interface SendTestWebhookState {
  accepted: boolean;
  /** Why the receiver refused it, when it did. */
  error?: string;
  /** The receiver's HTTP status (202 = accepted, 409 = paused). */
  status: number;
  webhookId: string;
}

// ── listWebhookCalls (never)
export interface WebhookCallsCursor {
  createdAt: string;
  id: string;
}
export interface ListWebhookCallsArgs {
  /** `nextCursor` of the previous page; omit for the newest calls. */
  cursor?: WebhookCallsCursor;
  webhookId: string;
}
export interface ListWebhookCallsState {
  calls: InboundWebhookDeliveryItem[];
  /** Pass back as `cursor` for older calls; absent on the last page. */
  nextCursor?: WebhookCallsCursor;
  webhookId: string;
}

// ── deleteWebhook (required)
export interface DeleteWebhookState {
  deleted: true;
  identifier: string;
  name: string | null;
  webhookId: string;
}

// ── Failure: the state of any failed call
export type WebhookToolErrorCode =
  | 'bad_request' // the change was refused (invalid settings, Channel membership, …)
  | 'disabled' // webhooks are not enabled for this user
  | 'forbidden' // only the creator (or a workspace admin, to pause/delete) may do this
  | 'not_found' // no such custom webhook of this agent (an MCP Events subscription id included)
  | 'not_in_channel' // a Channel destination outside a Channel run (or a Thread outside a Thread)
  | 'plan_limit_reached' // as many webhooks as the plan allows exist
  | 'plan_unavailable' // the plan does not include webhooks
  | 'rate_limited' // too many calls or routes
  | 'unknown';
export interface WebhookToolErrorState {
  error: { code: WebhookToolErrorCode; message: string };
}

export const WEBHOOK_TOOL_ERROR_CODES: readonly WebhookToolErrorCode[] = [
  'bad_request',
  'disabled',
  'forbidden',
  'not_found',
  'not_in_channel',
  'plan_limit_reached',
  'plan_unavailable',
  'rate_limited',
  'unknown',
];
