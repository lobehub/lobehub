import type { InboundWebhookError } from '@lobechat/types';

export const McpEventsIdentifier = 'builtin-mcp-events';

export const McpEventsApiName = {
  checkSubscription: 'checkSubscription',
  listEventTypes: 'listEventTypes',
  listSubscriptions: 'listSubscriptions',
  renameSubscription: 'renameSubscription',
  subscribeEvent: 'subscribeEvent',
  unsubscribeEvent: 'unsubscribeEvent',
} as const;

// ── listEventTypes（humanIntervention: never）
export interface ListEventTypesArgs {
  /** 连接器 identifier；省略 = 当前 agent 可用的全部支持 events 的连接器 */
  connector?: string;
}
export interface McpEventTypeItem {
  connector: { identifier: string; name: string };
  description?: string;
  inputSchema?: Record<string, unknown>;
  name: string;
  /** false = 该事件类型不支持 webhook 投递，无法订阅 */
  subscribable: boolean;
}
export interface ListEventTypesState {
  errors?: { connector: string; message: string }[];
  eventTypes: McpEventTypeItem[];
}

// ── subscribeEvent（humanIntervention: required）
export interface SubscribeEventArgs {
  arguments?: Record<string, unknown>;
  /** 连接器 identifier */
  connector: string;
  /** Post to the current conversation, the default direct Channel, or only the run's Topic. */
  deliverTo?: 'channel' | 'thread' | 'topic';
  /** 事件到达时 agent 应该做什么 */
  instructions: string;
  /** 事件类型名 */
  name: string;
  /** How lists show this subscription; defaults to the event type name. */
  title?: string;
}
export interface McpEventSubscriptionSummary {
  arguments: Record<string, unknown>;
  connector: { identifier: string; name: string };
  /** Where each event’s result is posted when a Channel target is set. */
  deliversTo?: 'channel' | 'thread';
  /**
   * The event it follows: fixed for its life, and what every wake message carries as
   * `<mcpEvent event=…>`. Renaming the subscription never changes it.
   */
  eventName: string;
  /** null = 永不过期 */
  expiresAt: string | null;
  id: string;
  instructions: string | null;
  lastError: InboundWebhookError | null;
  /** What people call it: the title given when subscribing, or the event name; free to rename. */
  name: string | null;
  status: 'active' | 'error' | 'terminated';
  /** The topic its events run in; listed only when listing the whole agent. */
  topic?: { id: string; title: string | null } | null;
}
export interface SubscribeEventState {
  subscription: McpEventSubscriptionSummary;
}

// ── listSubscriptions（never）：当前 topic 的订阅，或 scope: 'agent' 时当前 agent 下本人创建的全部订阅
export type ListSubscriptionsScope = 'agent' | 'topic';
export interface ListSubscriptionsArgs {
  /** `topic` (default): this topic's subscriptions. `agent`: every one of this agent made by this user. */
  scope?: ListSubscriptionsScope;
}
export interface ListSubscriptionsState {
  scope?: ListSubscriptionsScope;
  subscriptions: McpEventSubscriptionSummary[];
}

/** Any subscription of this agent made by this user, in any topic. */
export interface SubscriptionIdArgs {
  subscriptionId: string;
}

// ── renameSubscription（never）：只改显示名，eventName 不变
export interface RenameSubscriptionArgs extends SubscriptionIdArgs {
  /** The new display name; empty shows the event name again. */
  name: string;
}

// ── renameSubscription / checkSubscription
export interface SubscriptionState {
  subscription: McpEventSubscriptionSummary;
}

// ── unsubscribeEvent（never）
export type UnsubscribeEventArgs = SubscriptionIdArgs;
export interface UnsubscribeEventState {
  eventName: string;
  name: string | null;
  removed: true;
  subscriptionId: string;
}

// ── 失败：任何 API 失败时，工具结果的 state 为这个形状
export type McpEventsToolErrorCode =
  | 'feature_disabled'
  | 'public_url_required' // APP_URL 不是公网 https
  | 'connector_not_found'
  | 'events_unsupported' // 连接器不支持 events
  | 'delivery_unsupported' // 事件类型不支持 webhook 投递
  | 'forbidden' // 无权限或连接器未认证
  | 'invalid_arguments' // 参数不符合 inputSchema
  | 'callback_unreachable' // server 连不上回调地址
  | 'channel_unsupported' // Channel 里不是由消息发起的运行不能订阅：不知道结果该发到哪个 Channel / Thread
  | 'limit_reached' // topic 或连接器的订阅数达到上限
  | 'plan_limit_reached' // 达到套餐允许的数量
  | 'plan_unavailable' // 套餐不包含订阅
  | 'not_found' // 目标不存在，或不是当前 agent 下本人创建的订阅
  | 'rate_limited' // 检查过于频繁
  | 'unknown';
export interface McpEventsToolErrorState {
  error: { code: McpEventsToolErrorCode; message: string };
}

export const MCP_EVENTS_TOOL_ERROR_CODES: readonly McpEventsToolErrorCode[] = [
  'callback_unreachable',
  'channel_unsupported',
  'connector_not_found',
  'delivery_unsupported',
  'events_unsupported',
  'feature_disabled',
  'forbidden',
  'invalid_arguments',
  'limit_reached',
  'not_found',
  'plan_limit_reached',
  'plan_unavailable',
  'public_url_required',
  'rate_limited',
  'unknown',
];
