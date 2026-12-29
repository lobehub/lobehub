import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  agents,
  agentsToSessions,
  chatGroups,
  chatGroupsAgents,
  messages,
  sessions,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const ownerId = 'topic-parent-visibility-owner';
const memberId = 'topic-parent-visibility-member';
const workspaceId = 'topic-parent-visibility-workspace';
const serverDB: LobeChatDatabase = await getTestDB();
const isServerDB = process.env.TEST_SERVER_DB === '1';

const owner = new TopicModel(serverDB, ownerId, workspaceId);
const member = new TopicModel(serverDB, memberId, workspaceId);

const ids = (rows: unknown[]) => rows.map((row) => (row as { id: string }).id).toSorted();

/** Only the owner of the private agents and group may list these. */
const hidden = ['private-agent', 'private-group', 'private-session', 'private-virtual'];
const shared = ['no-parent', 'own-public', 'shared-agent'];

describe('TopicModel lists leave out topics of another member’s private agent or group', () => {
  beforeEach(async () => {
    await deleteTestUsers(serverDB);
    await serverDB.insert(users).values([{ id: ownerId }, { id: memberId }]);
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });

    const scope = { userId: ownerId, workspaceId };
    await serverDB.insert(agents).values([
      { ...scope, id: 'pv-shared', visibility: 'public' },
      { ...scope, id: 'pv-private', visibility: 'private' },
      // A group made private keeps its virtual members public.
      { ...scope, id: 'pv-virtual', virtual: true, visibility: 'public' },
    ]);
    await serverDB
      .insert(chatGroups)
      .values({ ...scope, id: 'pv-group', title: 'Private group', visibility: 'private' });
    await serverDB
      .insert(chatGroupsAgents)
      .values({ ...scope, agentId: 'pv-virtual', chatGroupId: 'pv-group' });
    await serverDB.insert(sessions).values({ ...scope, id: 'pv-session', slug: 'pv-session' });
    await serverDB
      .insert(agentsToSessions)
      .values({ ...scope, agentId: 'pv-private', sessionId: 'pv-session' });

    const topic = (id: string, values: Partial<typeof topics.$inferInsert> = {}) => ({
      ...scope,
      id,
      title: `roadmap ${id}`,
      ...values,
    });
    await serverDB.insert(topics).values([
      topic('no-parent'),
      topic('shared-agent', { agentId: 'pv-shared' }),
      // A topic's own visibility decides over its agent's.
      topic('own-public', { agentId: 'pv-private', visibility: 'public' }),
      topic('private-agent', { agentId: 'pv-private' }),
      topic('private-group', { agentId: 'pv-shared', groupId: 'pv-group' }),
      topic('private-session', { sessionId: 'pv-session' }),
      topic('private-virtual', { agentId: 'pv-virtual' }),
    ]);
    await serverDB.insert(messages).values(
      [...hidden, ...shared].map((topicId) => ({
        ...scope,
        content: 'roadmap',
        id: `msg-${topicId}`,
        role: 'user' as const,
        topicId,
      })),
    );
  });

  afterEach(async () => {
    await deleteTestUsers(serverDB);
  });

  // `getTopics` without an agent or group. This branch only holds rows with no session or group.
  it('filters the workspace-wide list before paging, so items and total agree', async () => {
    const page = await member.query({ pageSize: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.total).toBe(3);

    expect(ids((await member.query()).items)).toEqual(shared);

    const own = await owner.query();
    expect(ids(own.items)).toEqual([...shared, 'private-agent', 'private-virtual'].toSorted());
    expect(own.total).toBe(5);
  });

  it('returns nothing for a private group, and leaves its topics out of an agent’s list', async () => {
    expect(await member.query({ groupId: 'pv-group' })).toEqual({ items: [], total: 0 });
    expect(ids((await owner.query({ groupId: 'pv-group' })).items)).toEqual(['private-group']);

    expect(ids((await member.query({ agentId: 'pv-shared' })).items)).toEqual(['shared-agent']);
    expect(ids((await owner.query({ agentId: 'pv-shared' })).items)).toEqual([
      'private-group',
      'shared-agent',
    ]);
  });

  it('leaves them out of the status feed, the counts, the ranking and the recent list', async () => {
    // The feed has always kept a private agent's topics out, own visibility or not.
    expect(ids(await member.queryTopics())).toEqual(['no-parent', 'shared-agent']);
    expect(await member.count()).toBe(3);
    expect(ids(await member.rank())).toEqual(shared);
    expect(ids(await member.queryRecent())).toEqual(['own-public', 'shared-agent']);

    expect(ids(await owner.queryTopics())).toEqual([...hidden, ...shared].toSorted());
    expect(await owner.count()).toBe(7);
    expect(ids(await owner.rank())).toEqual([...hidden, ...shared].toSorted());
  });

  // Keyword search uses pg_search (BM25), which only the server test DB has.
  it.skipIf(!isServerDB)('leaves them out of a search over the whole workspace', async () => {
    expect(ids(await member.queryByKeyword('roadmap', {}))).toEqual(shared);
    expect(ids(await owner.queryByKeyword('roadmap', {}))).toEqual(
      [...hidden, ...shared].toSorted(),
    );
  });
});
