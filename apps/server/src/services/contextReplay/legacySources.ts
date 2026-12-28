import { matchDocumentIds } from '@lobechat/context-engine';
import type { ContextReplaySnapshot } from '@lobechat/types';
import { eq, inArray, min, sql } from 'drizzle-orm';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { messagePlugins, messages, topicDocuments, topics } from '@/database/schemas';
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

const bindingIdOf = (source: string) => {
  if (!source.startsWith('document:')) return undefined;
  const id = source.slice('document:'.length);
  return isUuid(id) ? id : undefined;
};

/** Every document, file or binding id these snapshots show the model. */
const idsShown = (snapshots: ContextReplaySnapshot[]) =>
  snapshots
    .flatMap(({ changes, system }) => [
      ...(system ?? []),
      ...changes.flatMap((change) => change.messages),
    ])
    .flatMap(({ content }) => matchDocumentIds(JSON.stringify(content)));

/**
 * What the whole conversation holds: when it started, which agents took part, and every
 * document-like id its messages, tools or topic documents named. Read by topic, since a caller
 * only loads the newest part of a long or compressed conversation, while the snapshots inherit
 * from all of it.
 */
const conversationFacts = async (db: LobeChatDatabase, topicIds: string[]) => {
  const inTopics = inArray(messages.topicId, topicIds);
  // A user's reference to a document can hold its id with markdown escapes (`docs\_…`).
  const named = sql<string>`regexp_matches(
    concat_ws(' ', replace(${messages.content}, ${'\\_'}, '_'), ${messagePlugins.arguments},
      ${messagePlugins.state}::text),
    '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|(?:docs|file)_[0-9A-Za-z_]+', 'g'
  )`;
  const [created, byAgent, inMessages, inTopic] = await Promise.all([
    // The first messages may have been deleted since.
    db.select({ startedAt: topics.createdAt }).from(topics).where(inArray(topics.id, topicIds)),
    db
      .select({ agentId: messages.agentId, startedAt: min(messages.createdAt) })
      .from(messages)
      .where(inTopics)
      .groupBy(messages.agentId),
    db
      .selectDistinct({ match: sql<string>`(${named})[1]` })
      .from(messages)
      .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(inTopics),
    // The open topic document goes into the prompt without any message naming it.
    db
      .select({ id: topicDocuments.documentId })
      .from(topicDocuments)
      .where(inArray(topicDocuments.topicId, topicIds)),
  ]);
  return {
    agentIds: byAgent.flatMap(({ agentId }) => agentId ?? []),
    startedAt: new Date(
      Math.min(...[...created, ...byAgent].map(({ startedAt }) => startedAt!.getTime())),
    ),
    namedIds: [
      ...inMessages.flatMap(({ match }) => matchDocumentIds(match)),
      ...inTopic.map(({ id }) => id),
    ],
  };
};

/**
 * Shortens the source lists of snapshots written when every document of the agent counted as a
 * source, and stores the result. Later snapshots inherit the lists of earlier ones and reading
 * a snapshot renews it, so an active conversation would otherwise carry such a list for as
 * long as it stays active.
 *
 * A document is dropped only when its content cannot have been in a prompt: it is readable now,
 * has been progressive since it was created or since before the conversation's first message,
 * and neither a snapshot, another provider, a message nor a tool of the conversation named it.
 * Everything else stays and is checked as before, so a document that was injected still resets the history
 * when access to it is lost. A failed lookup throws, like any other access check.
 */
export const narrowLegacyDocumentSources = async (
  ctx: { agentId?: string; db: LobeChatDatabase; userId: string; workspaceId?: string },
  snapshots: Record<string, ContextReplaySnapshot>,
  /** False when the store could not be read: what was loaded may be older than what it holds. */
  { persist }: { persist: boolean },
): Promise<Record<string, ContextReplaySnapshot>> => {
  const legacy = Object.values(snapshots).filter((snapshot) => !snapshot.injectedSourcesOnly);
  const isLong = ({ sourceIds }: ContextReplaySnapshot) =>
    sourceIds.length > LEGACY_DOCUMENT_SOURCE_LIMIT &&
    sourceIds.filter(bindingIdOf).length > LEGACY_DOCUMENT_SOURCE_LIMIT;
  if (!legacy.some(isLong)) return snapshots;

  const written = await ctx.db
    .select({ id: messages.id, topicId: messages.topicId })
    .from(messages)
    .where(
      inArray(
        messages.id,
        legacy.map((snapshot) => snapshot.invocationId),
      ),
    );
  const topicIds = [...new Set(written.flatMap(({ topicId }) => topicId ?? []))];
  // Without a topic for each, there is no telling what else their conversation contained.
  if (written.length < legacy.length || written.some(({ topicId }) => !topicId)) return snapshots;
  const conversation = await conversationFacts(ctx.db, topicIds);

  const all = Object.values(snapshots);
  const shown = new Set([...idsShown(all), ...conversation.namedIds]);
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

  const kept = new Set(
    await new AgentDocumentModel(
      ctx.db,
      ctx.userId,
      ctx.workspaceId,
    ).listPossiblyInjectedBindingIds([...unseen], {
      agentIds: [...new Set([...(ctx.agentId ? [ctx.agentId] : []), ...conversation.agentIds])],
      listedDocumentIds: [...shown].filter((id) => !isUuid(id)),
      unchangedSince: conversation.startedAt,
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
  if (persist) await redisService.contextReplay.replace(ctx.userId, narrowed);

  return {
    ...snapshots,
    ...Object.fromEntries(narrowed.map((snapshot) => [snapshot.invocationId, snapshot])),
  };
};
