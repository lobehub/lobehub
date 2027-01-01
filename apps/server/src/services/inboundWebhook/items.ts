import type { InboundWebhookItem, InboundWebhookRouteItem } from '@lobechat/types';
import {
  activeWebhookRoutes,
  genericWebhookIdentifierOf,
  normalizeGenericWebhookRoutes,
  resolveWebhookDeliveryPlan,
} from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';

import { visibleDeliveryChannels } from '@/business/server/channel/deliveryChannels';
import type { InboundWebhookView } from '@/database/models/inboundWebhook';
import {
  agents,
  channelMessages,
  channelThreads,
  topics,
  userConnectors,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { normalizeInboxAgentMeta } from '@/database/utils/inboxAgent';
import { notTrashed } from '@/database/utils/softDelete';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

import { getInboundWebhookKind } from './kinds';
import { genericWebhookEndpoint } from './kinds/generic/token';

export interface InboundWebhookActor {
  userId: string;
  workspaceId?: string | null;
  workspaceRole?: string;
}
/**
 * Runs execute as the row's creator, so what a row runs (its task, approvals, URL, test calls)
 * is the creator's alone; managing it (pause, delete, check) is shared with workspace admins.
 */
export const canConfigureInboundWebhook = (actor: InboundWebhookActor, row: InboundWebhookView) =>
  row.userId === actor.userId;

export const canManageInboundWebhook = (actor: InboundWebhookActor, row: InboundWebhookView) =>
  row.userId === actor.userId ||
  (!!actor.workspaceId &&
    row.workspaceId === actor.workspaceId &&
    ['owner', 'admin'].includes(actor.workspaceRole ?? ''));

/** The existing Topic a `reuse` generic webhook continues, when its creator picked one. */
const pinnedTopicId = (row: InboundWebhookView) =>
  row.kind === 'generic' && row.config.topicMode === 'reuse' ? row.config.topicId : undefined;

/** How a Thread is named in a list: the start of the message it grew from. */
const THREAD_TITLE_LENGTH = 80;

/**
 * The Channels (and Threads) rows post to, as the caller sees them: a Channel they are not a member
 * of is left out, so its title and Threads stay private.
 */
async function deliveryChannels(
  db: LobeChatDatabase,
  rows: InboundWebhookView[],
  actor: InboundWebhookActor,
) {
  const routeRefs = rows.flatMap((r) =>
    r.kind === 'generic' ? normalizeGenericWebhookRoutes(r.config) : [],
  );
  const channelIds = [
    ...new Set([
      ...rows.flatMap((r) => (r.kind === 'mcp_events' ? (r.config.delivery?.channelId ?? []) : [])),
      ...routeRefs.map((route) => route.channelId),
    ]),
  ];
  const threadIds = [
    ...new Set([
      ...rows.flatMap((r) => (r.kind === 'mcp_events' ? (r.config.delivery?.threadId ?? []) : [])),
      ...routeRefs.flatMap((route) => (route.threadId ? [route.threadId] : [])),
    ]),
  ];
  if (!channelIds.length)
    return {
      channels: new Map<string, { isDirect?: boolean; projectId: string | null; title: string }>(),
      threads: [],
    };
  const [channels, threads] = await Promise.all([
    visibleDeliveryChannels(
      db,
      { userId: actor.userId, workspaceId: actor.workspaceId ?? undefined },
      channelIds,
    ),
    threadIds.length
      ? db
          .select({
            channelId: channelThreads.channelId,
            content: channelMessages.content,
            id: channelThreads.id,
          })
          .from(channelThreads)
          .innerJoin(
            channelMessages,
            and(
              eq(channelMessages.channelId, channelThreads.channelId),
              eq(channelMessages.id, channelThreads.rootMessageId),
            ),
          )
          .where(and(inArray(channelThreads.id, threadIds), notTrashed(channelThreads.isDeleted)))
      : [],
  ]);
  return {
    channels,
    threads,
  };
}

/** Select public projections only; credentials and opaque runtime state never cross this boundary. */
export async function inboundWebhookItems(
  db: LobeChatDatabase,
  rows: InboundWebhookView[],
  actor: InboundWebhookActor,
): Promise<InboundWebhookItem[]> {
  if (!rows.length) return [];
  const [connectorRows, agentRows, topicRows, delivery] = await Promise.all([
    db
      .select({
        agentId: userConnectors.agentId,
        id: userConnectors.id,
        identifier: userConnectors.identifier,
        metadata: userConnectors.metadata,
        name: userConnectors.name,
      })
      .from(userConnectors)
      .where(
        inArray(
          userConnectors.id,
          rows.flatMap((r) => (r.connectorId ? [r.connectorId] : [])),
        ),
      ),
    db
      .select({
        avatar: agents.avatar,
        backgroundColor: agents.backgroundColor,
        id: agents.id,
        slug: agents.slug,
        title: agents.title,
      })
      .from(agents)
      .where(
        and(
          inArray(
            agents.id,
            rows.map((r) => r.agentId),
          ),
          // The list is workspace-wide, but an agent is not: a private agent stays hidden from
          // the other members, as it does on every agent read path.
          buildWorkspaceWhere(
            { userId: actor.userId, workspaceId: actor.workspaceId ?? undefined },
            {
              isDeleted: agents.isDeleted,
              userId: agents.userId,
              visibility: agents.visibility,
              workspaceId: agents.workspaceId,
            },
          ),
        ),
      ),
    db
      .select({ agentId: topics.agentId, id: topics.id, title: topics.title })
      .from(topics)
      .where(
        and(
          inArray(
            topics.id,
            rows.flatMap((r) => [r.topicId, pinnedTopicId(r)].filter((id): id is string => !!id)),
          ),
          // A trashed Topic is one calls no longer reach, so it is not shown as where they go.
          notTrashed(topics.isDeleted),
        ),
      ),
    deliveryChannels(db, rows, actor),
  ]);
  // The default agent is stored without a title or avatar. Resolve it the way
  // every other agent read path does, so the list shows the same name and
  // avatar as the sidebar; the slug only serves that lookup.
  const toAgentItem = ({ slug, ...agent }: (typeof agentRows)[number]) =>
    normalizeInboxAgentMeta(agent, { slug });

  return rows
    .filter((r) => ['active', 'error', 'terminated', 'paused'].includes(r.status))
    .flatMap((row): InboundWebhookItem[] => {
      const kind = getInboundWebhookKind(row.kind);
      if (!kind) return [];
      const agentRow = agentRows.find((a) => a.id === row.agentId);
      // Without the agent, its Topic, the connector it owns and its task are its details too.
      const connector = connectorRows.find(
        (c) => c.id === row.connectorId && (agentRow || !c.agentId),
      );
      const canManage = canManageInboundWebhook(actor, row);
      const canConfigure = !!agentRow && canConfigureInboundWebhook(actor, row);
      // The Topic calls go to, as the waker resolves it: one that still exists and is this agent's.
      // A picked Topic that was deleted or moved is gone, and calls use the webhook's own.
      const topicRow = agentRow
        ? topicRows.find(
            (t) => t.id === (row.topicId ?? pinnedTopicId(row)) && t.agentId === row.agentId,
          )
        : undefined;
      const normalizedRoutes =
        row.kind === 'generic' ? normalizeGenericWebhookRoutes(row.config) : [];
      const deliveryPlan = resolveWebhookDeliveryPlan(row);
      const target =
        row.kind === 'mcp_events'
          ? row.config.delivery
          : deliveryPlan.kind === 'direct'
            ? deliveryPlan.delivery
            : undefined;
      const channel = target && delivery.channels.get(target.channelId);
      const thread =
        target?.threadId &&
        delivery.threads.find((t) => t.id === target.threadId && t.channelId === target.channelId);
      const canSeeRoute = (route: { channelId: string }) =>
        canConfigure || delivery.channels.has(route.channelId);
      const hiddenRouteCount = agentRow
        ? activeWebhookRoutes({ routes: normalizedRoutes }).filter((route) => !canSeeRoute(route))
            .length
        : 0;
      const routes: InboundWebhookRouteItem[] | undefined =
        agentRow && row.kind === 'generic' && normalizedRoutes.length
          ? normalizedRoutes.filter(canSeeRoute).map((route) => {
              const routeChannel = delivery.channels.get(route.channelId);
              const routeThread =
                route.threadId &&
                delivery.threads.find(
                  (t) => t.id === route.threadId && t.channelId === route.channelId,
                );
              return {
                channelId: route.channelId,
                channelTitle: routeChannel ? routeChannel.title : null,
                enabled: route.enabled !== false,
                ...(route.fallback && { fallback: true }),
                id: route.id,
                instructions: route.instructions ?? '',
                ...(routeChannel?.isDirect ? { isDirect: true } : {}),
                projectId: routeChannel ? routeChannel.projectId : null,
                threadId: route.threadId ?? null,
                threadTitle:
                  routeChannel && routeThread
                    ? routeThread.content.slice(0, THREAD_TITLE_LENGTH) || null
                    : null,
              };
            })
          : undefined;
      return [
        {
          agent: agentRow ? toAgentItem(agentRow) : null,
          canCheck: kind.canCheck,
          canConfigure,
          canManage,
          channel:
            target && channel
              ? {
                  id: target.channelId,
                  ...(channel.isDirect ? { isDirect: true } : {}),
                  projectId: channel.projectId,
                  threadId: target.threadId ?? null,
                  threadTitle: thread ? thread.content.slice(0, THREAD_TITLE_LENGTH) || null : null,
                  title: channel.title,
                }
              : null,
          connector: connector
            ? {
                agentId: connector.agentId,
                avatar: connector.metadata?.avatar ?? null,
                id: connector.id,
                identifier: connector.identifier,
                name: connector.name,
              }
            : null,
          createdAt: row.createdAt.toISOString(),
          creatorId: row.userId,
          // The call URL and the task it runs act on the agent, so they go with its visibility.
          // Holds no secret: the key goes in a header. Shown wherever the agent is.
          endpoint: row.kind === 'generic' && agentRow ? genericWebhookEndpoint(row.id) : null,
          expiresAt: kind.expiresAt?.(row) ?? null,
          ...(hiddenRouteCount ? { hiddenRouteCount } : {}),
          id: row.id,
          identifier:
            row.kind === 'generic' ? genericWebhookIdentifierOf(row) : row.config.eventName,
          instructions: agentRow ? row.instructions : null,
          kind: row.kind,
          lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
          lastError: row.lastError,
          name: row.name,
          ...(routes?.length ? { routes } : {}),
          source: kind.source(row),
          status: row.status as InboundWebhookItem['status'],
          topic: topicRow ? { id: topicRow.id, title: topicRow.title } : null,
        },
      ];
    });
}
