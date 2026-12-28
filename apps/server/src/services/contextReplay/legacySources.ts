import type { ContextReplaySnapshot } from '@lobechat/types';
import { inArray } from 'drizzle-orm';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { isUuid } from '@/database/utils/uuid';
import { redisService } from '@/server/services/redis';

/** Below this many documents a list is cheap to check as it is. */
export const LEGACY_DOCUMENT_SOURCE_LIMIT = 200;

/** The only providers that recorded every document of the agent as their source. */
const UNBOUNDED_PROVIDERS = new Set([
  'AgentDocumentContextInjector',
  'AgentDocumentMessageInjector',
]);

const DOCUMENT_ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|docs_\w+/gi;

const bindingIdOf = (source: string) => {
  if (!source.startsWith('document:')) return undefined;
  const id = source.slice('document:'.length);
  return isUuid(id) ? id : undefined;
};

/** Every document or binding id the model was shown by these snapshots. */
const idsShown = (snapshots: ContextReplaySnapshot[]) =>
  new Set(
    snapshots
      .flatMap(({ changes, system }) => [
        ...(system ?? []),
        ...changes.flatMap((change) => change.messages),
      ])
      .flatMap(({ content }) => JSON.stringify(content).match(DOCUMENT_ID) ?? [])
      .map((id) => id.toLowerCase()),
  );

/**
 * Shortens the source lists of snapshots written when every document of the agent counted as a
 * source, and stores the result. Later snapshots inherit the lists of earlier ones and reading
 * a snapshot renews it, so an active conversation would otherwise carry such a list for as
 * long as it stays active.
 *
 * A document is dropped only when its content cannot have been in a prompt: it is readable now,
 * has been progressive since before the conversation's first message, no snapshot shows its id,
 * and no other provider named it. Everything else stays and is checked as before, so a document
 * that was injected still resets the history when access to it is lost. A failed lookup throws,
 * like any other access check.
 *
 * Expects:
 * - `snapshots` are the ones the caller loaded for `messageIds`, the whole conversation.
 */
export const narrowLegacyDocumentSources = async (
  ctx: { agentId?: string; db: LobeChatDatabase; userId: string; workspaceId?: string },
  messageIds: string[],
  snapshots: Record<string, ContextReplaySnapshot>,
): Promise<Record<string, ContextReplaySnapshot>> => {
  const legacy = Object.values(snapshots).filter((snapshot) => !snapshot.injectedSourcesOnly);
  const isLong = ({ sourceIds }: ContextReplaySnapshot) =>
    sourceIds.length > LEGACY_DOCUMENT_SOURCE_LIMIT &&
    sourceIds.filter(bindingIdOf).length > LEGACY_DOCUMENT_SOURCE_LIMIT;
  if (!legacy.some(isLong)) return snapshots;

  const all = Object.values(snapshots);
  const shown = idsShown(all);
  const named = new Set(
    all.flatMap(({ changes }) =>
      changes
        .filter((change) => !UNBOUNDED_PROVIDERS.has(change.key))
        .flatMap((change) => change.sourceIds),
    ),
  );
  const unseen = new Set(
    legacy.flatMap(({ sourceIds }) =>
      sourceIds.flatMap((source) => {
        const id = bindingIdOf(source);
        return id && !shown.has(id.toLowerCase()) && !named.has(source) ? id : [];
      }),
    ),
  );

  const rows = await ctx.db
    .select({ agentId: messages.agentId, createdAt: messages.createdAt, id: messages.id })
    .from(messages)
    .where(inArray(messages.id, [...new Set(messageIds)]));
  const found = new Set(rows.map((row) => row.id));
  // Without the time of every snapshot there is nothing to compare a document's last change to.
  if (legacy.some((snapshot) => !found.has(snapshot.invocationId))) return snapshots;

  const kept = new Set(
    await new AgentDocumentModel(
      ctx.db,
      ctx.userId,
      ctx.workspaceId,
    ).listPossiblyInjectedBindingIds([...unseen], {
      agentIds: [
        ...new Set([ctx.agentId, ...rows.map((row) => row.agentId)].filter((id) => !!id)),
      ] as string[],
      listedDocumentIds: [...shown].filter((id) => id.startsWith('docs_')),
      unchangedSince: new Date(Math.min(...rows.map((row) => row.createdAt.getTime()))),
    }),
  );
  const keep = (source: string) => {
    const id = bindingIdOf(source);
    return !id || !unseen.has(id) || kept.has(id);
  };
  const narrowed = legacy.map((snapshot) => ({
    ...snapshot,
    changes: snapshot.changes.map((change) => ({
      ...change,
      sourceIds: change.sourceIds.filter(keep),
    })),
    injectedSourcesOnly: true,
    sourceIds: snapshot.sourceIds.filter(keep),
  }));
  await redisService.contextReplay.replace(ctx.userId, narrowed);

  return {
    ...snapshots,
    ...Object.fromEntries(narrowed.map((snapshot) => [snapshot.invocationId, snapshot])),
  };
};
