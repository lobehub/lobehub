// @vitest-environment node
import { asc, desc } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend, type ElasticsearchFtsSearchClient } from '../elasticsearch';
import { FtsSearchRepo } from '../index';
import { describeFtsSearchChannelTopicBehavior } from './channelTopicBehavior';

const db: LobeChatDatabase = await getTestDB();

const extractQueryText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = extractQueryText(item);
      if (found) return found;
    }
    return '';
  }
  const record = node as Record<string, unknown>;
  if (typeof record.query === 'string') return record.query;
  for (const value of Object.values(record)) {
    const found = extractQueryText(value);
    if (found) return found;
  }
  return '';
};

/**
 * Unfiltered DB-backed ES stub: returns every matching row regardless of user,
 * workspace, senderId, or channel membership so PostgreSQL hydration must
 * enforce every visibility rule, and supports `search_after` paging.
 */
const createUnfilteredClient = () => {
  const search = vi.fn(
    async ({ body, entity }: { body: Record<string, unknown>; entity?: string }) => {
      const queryText = extractQueryText((body.query as { bool?: { must?: unknown } })?.bool?.must)
        .trim()
        .toLowerCase();
      const size = (body.size as number | undefined) ?? 100;
      const after = body.search_after as [number, string] | undefined;

      const allRows =
        entity === 'messages'
          ? (
              await db
                .select({
                  content: messages.content,
                  id: messages.id,
                  sortTime: messages.createdAt,
                })
                .from(messages)
                .orderBy(desc(messages.createdAt), asc(messages.id))
            ).filter((row) => !queryText || (row.content ?? '').toLowerCase().includes(queryText))
          : (
              await db
                .select({
                  content: topics.content,
                  description: topics.description,
                  id: topics.id,
                  sortTime: topics.updatedAt,
                  title: topics.title,
                })
                .from(topics)
                .orderBy(desc(topics.updatedAt), asc(topics.id))
            ).filter(
              (row) =>
                !queryText ||
                [row.title, row.content, row.description]
                  .filter(Boolean)
                  .join(' ')
                  .toLowerCase()
                  .includes(queryText),
            );

      const startIndex = after
        ? Math.max(
            0,
            allRows.findIndex((row) => row.sortTime.getTime() === after[0] && row.id === after[1]) +
              1,
          )
        : 0;
      const page = allRows.slice(startIndex, startIndex + size);

      return {
        hits: {
          hits: page.map((row, index) => ({
            _id: row.id,
            _score: 100 - (startIndex + index),
            sort: [row.sortTime.getTime(), row.id],
          })),
          total: { value: allRows.length },
        },
      };
    },
  );

  return { search } as unknown as ElasticsearchFtsSearchClient & {
    search: ReturnType<typeof vi.fn>;
  };
};

describe('FtsSearchRepo channel topic visibility (elasticsearch)', () => {
  describeFtsSearchChannelTopicBehavior({
    createRepo: (database, userId, workspaceId, callerAgentVisibility) =>
      new FtsSearchRepo(database, userId, workspaceId, callerAgentVisibility, {
        backend: new ElasticsearchFtsSearchBackend(database, {
          client: createUnfilteredClient(),
          indexNamespace: 'channel-topic-test',
        }),
      }),
    db,
  });

  describe('search_after paging past unreadable channel runs', () => {
    const ownerId = 'es-chn-page-owner';
    const memberId = 'es-chn-page-member';
    const outsiderId = 'es-chn-page-outsider';
    const workspaceId = 'es-chn-page-ws';
    const agentId = 'es-chn-page-agent';
    const channelId = 'chn_es_page';

    beforeEach(async () => {
      await db.delete(channels);
      await db.delete(users);
      await db.insert(users).values([{ id: ownerId }, { id: memberId }, { id: outsiderId }]);
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'ES Page', primaryOwnerId: ownerId, slug: workspaceId });
      await db.insert(workspaceMembers).values([
        { role: 'owner', userId: ownerId, workspaceId },
        { role: 'member', userId: memberId, workspaceId },
        { role: 'member', userId: outsiderId, workspaceId },
      ]);
      await db
        .insert(agents)
        .values({ id: agentId, userId: ownerId, visibility: 'public', workspaceId });
      await db
        .insert(channels)
        .values({ id: channelId, title: 'paging', userId: ownerId, workspaceId });
      const inserted = await db
        .insert(channelMembers)
        .values([
          { actorType: 'user', channelId, role: 'owner', userId: ownerId },
          { actorType: 'user', channelId, role: 'member', userId: memberId },
          { actorType: 'user', channelId, role: 'member', userId: outsiderId },
          { actorType: 'agent', agentId, channelId, config: {}, name: 'Agent' },
        ])
        .returning();
      const memberIds: Record<string, string> = {};
      for (const row of inserted) memberIds[row.userId ?? 'agent'] = row.id;

      const seedRun = async (id: string, userId: string, time: Date, seq: number) => {
        await db.insert(topics).values({
          agentId,
          createdAt: time,
          id,
          title: `kestrel ${id}`,
          trigger: 'channel',
          updatedAt: time,
          userId,
          workspaceId,
        });
        const [channelMessage] = await db
          .insert(channelMessages)
          .values({
            channelId,
            content: id,
            requestKey: `req-es-page-${seq}`,
            routingStatus: 'assigned',
            sequence: seq,
            userId,
          })
          .returning();
        await db.insert(channelJobs).values({
          channelId,
          memberId: memberIds.agent,
          messageId: channelMessage.id,
          requesterMemberId: memberIds[userId],
          topicId: id,
        });
        await db.insert(messages).values({
          agentId,
          content: `kestrel message ${id}`,
          createdAt: time,
          id: `msg-${id}`,
          role: 'assistant',
          topicId: id,
          updatedAt: time,
          userId,
          workspaceId,
        });
      };

      // limitPerType=2 yields a page size of 8; 10 newer unreadable runs fill page 1.
      for (let i = 0; i < 10; i += 1) {
        await seedRun(
          `tpc-unreadable-${String(i).padStart(2, '0')}`,
          outsiderId,
          new Date(Date.UTC(2026, 6, 10, 0, i)),
          i + 1,
        );
      }
      await seedRun('tpc-readable-page2', memberId, new Date(Date.UTC(2026, 6, 1, 0, 0)), 100);
    });

    afterEach(async () => {
      await db.delete(channels);
      await db.delete(users);
    });

    it('advances via search_after past unreadable channel topics and messages to return readable hits on page 2', async () => {
      const client = createUnfilteredClient();
      const repo = new FtsSearchRepo(db, memberId, workspaceId, undefined, {
        backend: new ElasticsearchFtsSearchBackend(db, {
          client,
          indexNamespace: 'channel-topic-page-test',
        }),
      });

      const topicHits = await repo.search({
        limitPerType: 2,
        query: 'kestrel',
        type: 'topic',
      });
      expect(topicHits.map((item) => item.id)).toEqual(['tpc-readable-page2']);
      expect(client.search).toHaveBeenCalledTimes(2);
      expect(client.search.mock.calls[1][0].body.search_after).toBeDefined();

      client.search.mockClear();

      const messageHits = await repo.search({
        limitPerType: 2,
        query: 'kestrel',
        type: 'message',
      });
      expect(messageHits.map((item) => item.id)).toEqual(['msg-tpc-readable-page2']);
      expect(client.search).toHaveBeenCalledTimes(2);
      expect(client.search.mock.calls[1][0].body.search_after).toBeDefined();
    });
  });
});
