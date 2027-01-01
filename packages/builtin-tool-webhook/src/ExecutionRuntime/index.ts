import type {
  BuiltinServerRuntimeOutput,
  GenericWebhookTopicMode,
  InboundWebhookBranchInput,
  InboundWebhookBranchItem,
  InboundWebhookBranchTargetItem,
  InboundWebhookChannelRouteInput,
  InboundWebhookDeliveryPage,
  InboundWebhookDeliverySelection,
  InboundWebhookItem,
  InboundWebhookKind,
  InboundWebhookRouteItem,
} from '@lobechat/types';

import type {
  CreateWebhookArgs,
  DeleteWebhookState,
  ListWebhookCallsArgs,
  ListWebhookCallsState,
  ListWebhooksState,
  RemoveWebhookRouteArgs,
  SendTestWebhookState,
  SetWebhookRouteArgs,
  UpdateWebhookArgs,
  WebhookDeliverTo,
  WebhookIdArgs,
  WebhookRouteState,
  WebhookRouteTarget,
  WebhookState,
  WebhookSummary,
  WebhookToolErrorCode,
  WebhookToolErrorState,
} from '../types';
import { WEBHOOK_TOOL_ERROR_CODES } from '../types';

/** What a custom webhook runs, as the management service takes it. */
interface WebhookSettings {
  autoApprove?: boolean;
  instructions?: string | null;
  name?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

/**
 * The server's webhook manager (`InboundWebhookManager`), scoped to the signed-in user. The
 * package has no database or network dependency; the server injects it.
 */
export interface WebhookManageService {
  /** Also returns the key; the runtime drops it before anything reaches the model or the UI. */
  create: (
    input: WebhookSettings & { agentId: string; delivery?: InboundWebhookDeliverySelection },
  ) => Promise<{ item: InboundWebhookItem; secret?: string }>;
  delete: (id: string) => Promise<unknown>;
  get: (id: string) => Promise<InboundWebhookItem>;
  list: (input: { agentId: string; kind: InboundWebhookKind }) => Promise<InboundWebhookItem[]>;
  listDeliveries: (
    id: string,
    cursor?: { createdAt: string; id: string },
  ) => Promise<InboundWebhookDeliveryPage>;
  removeRoute: (
    id: string,
    selector: { channelId?: string; routeId?: string; threadId?: string },
  ) => Promise<InboundWebhookItem>;
  sendTest: (id: string) => Promise<{ accepted: boolean; error?: string; status: number }>;
  update: (
    id: string,
    input: WebhookSettings & { delivery?: InboundWebhookDeliverySelection; paused?: boolean },
  ) => Promise<InboundWebhookItem>;
  upsertBranch?: (
    id: string,
    input: InboundWebhookBranchInput & { autoApprove?: boolean },
  ) => Promise<{ branch: InboundWebhookBranchItem; item: InboundWebhookItem }>;
  upsertRoute: (
    id: string,
    input: InboundWebhookChannelRouteInput & { autoApprove?: boolean },
  ) => Promise<{ item: InboundWebhookItem; route: InboundWebhookRouteItem }>;
}

/** Where a Channel run is answering: its Channel, and the Thread when it is in one. */
export interface WebhookChannelOrigin {
  channelId: string;
  threadId: string | null;
}

export interface WebhookRuntimeScope {
  /** The agent running the tool; every call is confined to its webhooks. */
  agentId: string;
  /** Resolves the Channel origin of this run; undefined outside a Channel run. */
  channelOrigin: () => Promise<WebhookChannelOrigin | undefined>;
}

export class WebhookToolError extends Error {
  constructor(
    readonly code: WebhookToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookToolError';
  }
}

/** The server's manager speaks a subset of these codes; anything else reads as `unknown`. */
const ERROR_CODES = new Set<WebhookToolErrorCode>(WEBHOOK_TOOL_ERROR_CODES);

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const notFound = () =>
  new WebhookToolError('not_found', 'No custom webhook with this id belongs to this agent.');

/** A custom webhook's row, narrowed so its settings can be read. */
type GenericWebhookItem = InboundWebhookItem & {
  source: Extract<InboundWebhookItem['source'], { kind: 'generic' }>;
};

const isGeneric = (item: InboundWebhookItem): item is GenericWebhookItem =>
  item.source.kind === 'generic';

/** The row as the model and the result card see it: settings and state, never a key. */
export const toWebhookSummary = (item: GenericWebhookItem): WebhookSummary => {
  const delivery = item.source.delivery;
  const deliversTo = item.channel
    ? {
        channelId: item.channel.id,
        channelTitle: item.channel.title,
        threadId: item.channel.threadId,
        threadTitle: item.channel.threadTitle,
      }
    : delivery
      ? {
          channelId: delivery.channelId,
          channelTitle: null,
          threadId: delivery.threadId ?? null,
          threadTitle: null,
        }
      : null;

  const routes = item.routes?.length
    ? item.routes.map((route) => ({
        channelId: route.channelId,
        channelTitle: route.channelTitle,
        enabled: route.enabled,
        ...(route.fallback && { fallback: true }),
        id: route.id,
        instructions: route.instructions,
        ...(route.isDirect ? { isDirect: true } : {}),
        threadId: route.threadId,
        threadTitle: route.threadTitle,
      }))
    : undefined;

  const branches = item.branches?.length
    ? item.branches.map((branch) => ({
        condition: branch.condition,
        enabled: branch.enabled,
        ...(branch.fallback ? { fallback: true } : {}),
        ...(branch.hiddenTargetCount ? { hiddenTargetCount: branch.hiddenTargetCount } : {}),
        id: branch.id,
        targets: branch.targets.map((target) => ({
          channelId: target.channelId,
          channelTitle: target.channelTitle,
          id: target.id,
          instructions: target.instructions,
          ...(target.isDirect ? { isDirect: true } : {}),
          threadId: target.threadId,
          threadTitle: target.threadTitle,
        })),
      }))
    : undefined;

  return {
    agentId: item.agent?.id ?? null,
    autoApprove: item.source.autoApprove,
    ...(branches && { branches }),
    canConfigure: item.canConfigure,
    canManage: item.canManage,
    createdAt: item.createdAt,
    deliversTo,
    endpoint: item.endpoint,
    ...(item.hiddenRouteCount ? { hiddenRouteCount: item.hiddenRouteCount } : {}),
    id: item.id,
    identifier: item.identifier,
    instructions: item.instructions,
    lastDeliveryAt: item.lastDeliveryAt,
    lastError: item.lastError,
    name: item.name,
    ...(routes && { routes }),
    status: item.status,
    topicMode: item.source.topicMode,
  };
};

const definedEntries = <T extends Record<string, unknown>>(value: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;

/**
 * Manages the current agent's custom webhooks for the agent, end to end. Every id is checked
 * against the agent and the kind first, so a webhook of another agent reads as not found, and an
 * MCP Events subscription (same table, managed by the MCP Events tool) is never touched here.
 * A key never leaves this class.
 */
export class WebhookExecutionRuntime {
  constructor(
    private readonly service: WebhookManageService,
    private readonly scope: WebhookRuntimeScope,
  ) {}

  private async result(read: () => Promise<unknown>): Promise<BuiltinServerRuntimeOutput> {
    try {
      const state = await read();
      return { content: JSON.stringify(state), state, success: true };
    } catch (error) {
      const candidate = error instanceof Error && 'code' in error ? error.code : undefined;
      const code =
        typeof candidate === 'string' && ERROR_CODES.has(candidate as WebhookToolErrorCode)
          ? (candidate as WebhookToolErrorCode)
          : 'unknown';
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Could not complete the webhook request.';
      const state: WebhookToolErrorState = { error: { code, message } };
      return { content: message, error: { message, type: code }, state, success: false };
    }
  }

  /**
   * A custom webhook of the current agent; anything else, including a malformed id, is not found.
   * An MCP Events subscription of this agent is named as such, so the model turns to its tool.
   */
  private async own(webhookId: string | undefined): Promise<GenericWebhookItem> {
    if (!webhookId || !UUID.test(webhookId)) throw notFound();
    let item: InboundWebhookItem;
    try {
      item = await this.service.get(webhookId);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'not_found') throw notFound();
      throw error;
    }
    if (item.agent?.id !== this.scope.agentId) throw notFound();
    if (!isGeneric(item))
      throw new WebhookToolError(
        'not_found',
        'This id is an MCP Events subscription, not a custom webhook. Manage it with the MCP Events tool (listSubscriptions, renameSubscription, checkSubscription, unsubscribeEvent).',
      );
    return item;
  }

  /** Resolve the current Channel or Thread, or let the server open the direct Channel. */
  private async resolveDelivery(
    deliverTo: WebhookDeliverTo | undefined,
    mode: 'create' | 'update',
  ): Promise<InboundWebhookDeliverySelection | undefined> {
    if (deliverTo === 'topic') return null;
    if (deliverTo === undefined && mode === 'update') return undefined;

    const origin = await this.scope.channelOrigin();
    if (!origin) {
      if (deliverTo === 'thread')
        throw new WebhookToolError('not_in_channel', 'This conversation is not in a Thread.');
      return deliverTo === 'channel' ? 'direct' : undefined;
    }
    if (deliverTo === 'channel') return { channelId: origin.channelId };
    if (deliverTo === 'thread' && !origin.threadId)
      throw new WebhookToolError(
        'not_in_channel',
        "This conversation is on the Channel's main timeline, not in a Thread. Use 'channel' or 'topic'.",
      );
    // 'thread', or the create default: where this run is answering.
    return {
      channelId: origin.channelId,
      ...(origin.threadId && { threadId: origin.threadId }),
    };
  }

  /** Resolve the Channel (or Thread) for a Layer 2 route tool call in the current Channel run. */
  private async resolveRouteTarget(
    target: WebhookRouteTarget | undefined,
  ): Promise<{ channelId: string; threadId?: string }> {
    const origin = await this.scope.channelOrigin();
    if (!origin)
      throw new WebhookToolError(
        'not_in_channel',
        'Channel routes can only be attached from inside a Channel conversation, or with the `lh webhook route` CLI.',
      );
    if (target === 'thread') {
      if (!origin.threadId)
        throw new WebhookToolError(
          'not_in_channel',
          "This conversation is on the Channel's main timeline, not in a Thread. Use target: 'channel'.",
        );
      return { channelId: origin.channelId, threadId: origin.threadId };
    }
    return { channelId: origin.channelId };
  }

  /** What the manager returns for a custom webhook is one; anything else is a server fault. */
  private summary(item: InboundWebhookItem) {
    if (!isGeneric(item)) throw new Error('The webhook manager returned a non-webhook row.');
    return toWebhookSummary(item);
  }

  listWebhooks = () =>
    this.result(async (): Promise<ListWebhooksState> => {
      const items = await this.service.list({ agentId: this.scope.agentId, kind: 'generic' });
      return {
        webhooks: items
          .filter((item) => item.agent?.id === this.scope.agentId)
          .filter(isGeneric)
          .map(toWebhookSummary),
      };
    });

  createWebhook = (args: CreateWebhookArgs = {}) =>
    this.result(async (): Promise<WebhookState> => {
      const delivery = await this.resolveDelivery(args.deliverTo, 'create');
      // Only the row is kept: the key is shown once, by the user, never in the conversation.
      const { item } = await this.service.create({
        agentId: this.scope.agentId,
        ...definedEntries({
          autoApprove: args.autoApprove,
          delivery,
          instructions: args.instructions,
          name: args.name,
          topicMode: args.topicMode,
        }),
      });
      return { webhook: this.summary(item) };
    });

  updateWebhook = (args: UpdateWebhookArgs) =>
    this.result(async (): Promise<WebhookState> => {
      const current = await this.own(args.webhookId);
      const delivery = await this.resolveDelivery(args.deliverTo, 'update');
      const changes = definedEntries({
        autoApprove: args.autoApprove,
        delivery,
        instructions: args.instructions,
        name: args.name,
        paused: args.paused,
        topicMode: args.topicMode,
      });
      if (Object.keys(changes).length === 0)
        throw new WebhookToolError('bad_request', 'Nothing to change: pass at least one setting.');
      return { webhook: this.summary(await this.service.update(current.id, changes)) };
    });

  setWebhookRoute = (args: SetWebhookRouteArgs) =>
    this.result(async (): Promise<WebhookRouteState> => {
      const current = await this.own(args.webhookId);
      const instructions = args.instructions === undefined ? undefined : args.instructions.trim();
      const condition = args.condition?.trim();
      const branchId = args.branchId?.trim();
      const target = await this.resolveRouteTarget(args.target);
      const enabled = args.enabled ?? true;

      if (this.service.upsertBranch && (branchId || condition || args.fallback !== undefined)) {
        const existingBranch = branchId
          ? current.branches?.find((b) => b.id === branchId)
          : args.fallback
            ? current.branches?.find((b) => b.fallback)
            : undefined;
        if (branchId && !existingBranch)
          throw new WebhookToolError('not_found', `No branch "${branchId}" on this webhook.`);
        const isFallback = Boolean(args.fallback) || Boolean(existingBranch?.fallback);
        const resolvedCondition = isFallback
          ? undefined
          : condition || existingBranch?.condition || instructions;
        if (!isFallback && !resolvedCondition)
          throw new WebhookToolError(
            'bad_request',
            'Pass condition for a conditional branch, or set fallback: true.',
          );
        const prevTargets = existingBranch?.targets ?? [];
        const sameDest = (t: { channelId: string; threadId: string | null }) =>
          t.channelId === target.channelId && (t.threadId ?? undefined) === target.threadId;
        const matchedIdx = prevTargets.findIndex(sameDest);
        const nextTarget = {
          channelId: target.channelId,
          ...(matchedIdx >= 0 ? { id: prevTargets[matchedIdx].id } : {}),
          ...(instructions !== undefined
            ? condition || isFallback || existingBranch
              ? { instructions }
              : {}
            : matchedIdx >= 0 && prevTargets[matchedIdx].instructions
              ? { instructions: prevTargets[matchedIdx].instructions }
              : {}),
          ...(target.threadId ? { threadId: target.threadId } : {}),
        };
        const nextTargets =
          matchedIdx >= 0
            ? prevTargets.map((t, i) =>
                i === matchedIdx
                  ? nextTarget
                  : {
                      channelId: t.channelId,
                      id: t.id,
                      ...(t.instructions ? { instructions: t.instructions } : {}),
                      ...(t.threadId ? { threadId: t.threadId } : {}),
                    },
              )
            : [
                ...prevTargets.map((t) => ({
                  channelId: t.channelId,
                  id: t.id,
                  ...(t.instructions ? { instructions: t.instructions } : {}),
                  ...(t.threadId ? { threadId: t.threadId } : {}),
                })),
                nextTarget,
              ];
        const { branch, item } = await this.service.upsertBranch(current.id, {
          ...(resolvedCondition ? { condition: resolvedCondition } : {}),
          enabled,
          ...(isFallback ? { fallback: true } : {}),
          ...(existingBranch ? { id: existingBranch.id } : {}),
          targets: nextTargets,
        });
        const savedTarget: InboundWebhookBranchTargetItem = branch.targets.find(sameDest) ??
          branch.targets.at(-1) ?? {
            channelId: target.channelId,
            channelTitle: null,
            id: branch.id,
            instructions: instructions ?? '',
            projectId: null,
            threadId: target.threadId ?? null,
            threadTitle: null,
          };
        return {
          route: {
            channelId: savedTarget.channelId,
            channelTitle: savedTarget.channelTitle,
            enabled: branch.enabled,
            ...(branch.fallback ? { fallback: true } : {}),
            id: branch.id,
            instructions: savedTarget.instructions || branch.condition,
            ...(savedTarget.isDirect ? { isDirect: true } : {}),
            threadId: savedTarget.threadId,
            threadTitle: savedTarget.threadTitle,
          },
          webhook: this.summary(item),
        };
      }

      const { item, route } = await this.service.upsertRoute(current.id, {
        channelId: target.channelId,
        enabled,
        ...(args.fallback ? { fallback: true } : {}),
        ...(instructions !== undefined && { instructions }),
        ...(target.threadId ? { threadId: target.threadId } : {}),
      });
      return {
        route: {
          channelId: route.channelId,
          channelTitle: route.channelTitle,
          enabled: route.enabled,
          ...(route.fallback && { fallback: true }),
          id: route.id,
          instructions: route.instructions,
          ...(route.isDirect ? { isDirect: true } : {}),
          threadId: route.threadId,
          threadTitle: route.threadTitle,
        },
        webhook: this.summary(item),
      };
    });

  removeWebhookRoute = (args: RemoveWebhookRouteArgs) =>
    this.result(async (): Promise<WebhookState> => {
      const current = await this.own(args.webhookId);
      const routeId = args.routeId?.trim();
      const selector = routeId ? { routeId } : await this.resolveRouteTarget(args.target);
      const updated = await this.service.removeRoute(current.id, selector);
      return { webhook: this.summary(updated) };
    });

  sendTestWebhook = (args: WebhookIdArgs) =>
    this.result(async (): Promise<SendTestWebhookState> => {
      const item = await this.own(args.webhookId);
      const { accepted, error, status } = await this.service.sendTest(item.id);
      return { accepted, ...(error && { error }), status, webhookId: item.id };
    });

  listWebhookCalls = (args: ListWebhookCallsArgs) =>
    this.result(async (): Promise<ListWebhookCallsState> => {
      const item = await this.own(args.webhookId);
      const cursor =
        args.cursor?.createdAt && args.cursor.id
          ? { createdAt: args.cursor.createdAt, id: args.cursor.id }
          : undefined;
      const page = await this.service.listDeliveries(item.id, cursor);
      return {
        calls: page.items,
        ...(page.nextCursor && { nextCursor: page.nextCursor }),
        webhookId: item.id,
      };
    });

  deleteWebhook = (args: WebhookIdArgs) =>
    this.result(async (): Promise<DeleteWebhookState> => {
      const item = await this.own(args.webhookId);
      await this.service.delete(item.id);
      return {
        deleted: true,
        identifier: item.identifier,
        name: item.name,
        webhookId: item.id,
      };
    });
}
