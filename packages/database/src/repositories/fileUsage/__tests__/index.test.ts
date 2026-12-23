// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  acceptances,
  agentDocuments,
  agents,
  agentsFiles,
  channelMembers,
  channelMessageFiles,
  channelMessages,
  channels,
  chatGroups,
  chatGroupsAgents,
  documents,
  files,
  generationBatches,
  generations,
  generationTopics,
  knowledgeBaseFiles,
  knowledgeBases,
  meetings,
  messages,
  messagesFiles,
  topics,
  users,
  verifyCheckResults,
  verifyEvidence,
  verifyRuns,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { FileUsageRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-usage-user';
const otherUserId = 'file-usage-other';
const workspaceId = 'file-usage-ws';

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(workspaces);
  await serverDB.delete(channels);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Usage',
    primaryOwnerId: userId,
    slug: 'file-usage-ws',
  });
});

afterEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(workspaces);
  await serverDB.delete(channels);
});

const addFile = async (id: string, scope: { workspaceId?: string } = {}) => {
  await serverDB.insert(files).values({
    fileType: 'image/png',
    id,
    name: `${id}.png`,
    size: 100,
    url: `files/${id}.png`,
    userId,
    workspaceId: scope.workspaceId,
  });
};

const addTopic = async (
  id: string,
  params: {
    isDeleted?: boolean;
    owner?: string;
    visibility?: 'private' | 'public';
    workspaceId?: string;
  } = {},
) => {
  await serverDB.insert(topics).values({
    id,
    isDeleted: params.isDeleted,
    title: `Topic ${id}`,
    userId: params.owner ?? userId,
    visibility: params.visibility,
    workspaceId: params.workspaceId,
  });
};

const attachToMessage = async (
  fileId: string,
  messageId: string,
  topicId: string | null,
  params: { owner?: string; workspaceId?: string } = {},
) => {
  const owner = params.owner ?? userId;
  await serverDB.insert(messages).values({
    content: 'see attached',
    id: messageId,
    role: 'user',
    topicId,
    userId: owner,
    workspaceId: params.workspaceId,
  });
  await serverDB
    .insert(messagesFiles)
    .values({ fileId, messageId, userId: owner, workspaceId: params.workspaceId });
};

const addKnowledgeBase = async (id: string, fileId: string) => {
  await serverDB.insert(knowledgeBases).values({ id, name: `Library ${id}`, userId });
  await serverDB.insert(knowledgeBaseFiles).values({ fileId, knowledgeBaseId: id, userId });
};

describe('FileUsageRepository.listUsages', () => {
  it('names each place once, however many references it holds', async () => {
    await addFile('f1');
    await addTopic('t1');
    await attachToMessage('f1', 'm1', 't1');
    await attachToMessage('f1', 'm2', 't1');
    await addKnowledgeBase('kb1', 'f1');
    await serverDB.insert(agents).values({ id: 'a1', title: 'Writer', userId });
    await serverDB.insert(agentsFiles).values({ agentId: 'a1', fileId: 'f1', userId });

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result.hiddenCount).toBe(0);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 't1', kind: 'topic', title: 'Topic t1' }),
        expect.objectContaining({ id: 'kb1', kind: 'knowledgeBase', title: 'Library kb1' }),
        expect.objectContaining({ id: 'a1', kind: 'agent', title: 'Writer' }),
      ]),
    );
    expect(result.items).toHaveLength(3);
  });

  it('says who used the file in each place and when, from its latest reference', async () => {
    await addFile('f1');
    await serverDB.update(users).set({ fullName: 'Zhou Yu' }).where(eq(users.id, userId));
    await serverDB
      .insert(agents)
      .values({ id: 'a1', slug: 'product-helper', title: 'Product helper', userId });
    await serverDB
      .insert(topics)
      .values({ agentId: 'a1', id: 't1', title: 'Launch rehearsal', userId });
    await serverDB.insert(messages).values([
      {
        content: 'v1',
        createdAt: new Date('2026-12-10T08:00:00Z'),
        id: 'm1',
        role: 'user',
        topicId: 't1',
        userId,
      },
      {
        content: 'v2',
        createdAt: new Date('2026-12-13T08:00:00Z'),
        id: 'm2',
        role: 'user',
        topicId: 't1',
        userId,
      },
    ]);
    await serverDB.insert(messagesFiles).values([
      { fileId: 'f1', messageId: 'm1', userId },
      { fileId: 'f1', messageId: 'm2', userId },
    ]);
    await serverDB.insert(channels).values({ id: 'c1', title: 'design', userId });
    await serverDB
      .insert(channelMembers)
      .values({ actorType: 'user', channelId: 'c1', role: 'member', status: 'active', userId });
    await serverDB.insert(channelMessages).values({
      channelId: 'c1',
      content: 'mock',
      createdAt: new Date('2026-12-12T08:00:00Z'),
      id: '00000000-0000-4000-8000-000000000002',
      requestKey: 'k2',
      routingStatus: 'unassigned',
      sequence: 1,
      userId,
    });
    await serverDB.insert(channelMessageFiles).values({
      fileId: 'f1',
      messageId: '00000000-0000-4000-8000-000000000002',
      sortOrder: 0,
    });
    await serverDB.insert(knowledgeBases).values({ id: 'kb1', name: 'Launch kit', userId });
    await serverDB.insert(knowledgeBaseFiles).values({
      createdAt: new Date('2026-12-14T08:00:00Z'),
      fileId: 'f1',
      knowledgeBaseId: 'kb1',
      userId,
    });

    const { items } = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(items).toEqual(
      expect.arrayContaining([
        {
          agentId: 'a1',
          agentSlug: 'product-helper',
          agentTitle: 'Product helper',
          groupId: null,
          id: 't1',
          kind: 'topic',
          referencedAt: new Date('2026-12-13T08:00:00Z'),
          title: 'Launch rehearsal',
        },
        {
          id: 'c1',
          kind: 'channel',
          referencedAt: new Date('2026-12-12T08:00:00Z'),
          senderName: 'Zhou Yu',
          title: 'design',
        },
        {
          id: 'kb1',
          kind: 'knowledgeBase',
          referencedAt: new Date('2026-12-14T08:00:00Z'),
          title: 'Launch kit',
        },
      ]),
    );
  });

  it("does not count the file's own mirror document, but counts a page built on it", async () => {
    await addFile('f1');
    const doc = {
      fileType: 'application/pdf',
      source: 'files/f1.png',
      totalCharCount: 1,
      totalLineCount: 1,
      userId,
    };
    await serverDB.insert(documents).values([
      { ...doc, fileId: 'f1', id: 'mirror', sourceType: 'file', title: 'f1.png' },
      { ...doc, fileId: 'f1', id: 'page', sourceType: 'api', title: 'Launch notes' },
    ]);

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result).toEqual({
      hiddenCount: 0,
      items: [
        {
          id: 'page',
          kind: 'document',
          referencedAt: expect.any(Date),
          sourceType: 'api',
          title: 'Launch notes',
        },
      ],
    });
  });

  it('counts the page an image was pasted into, which owns it without a join row', async () => {
    await addFile('f1');
    await serverDB
      .update(files)
      .set({ ownerId: 'page', ownerType: 'document' })
      .where(eq(files.id, 'f1'));
    await serverDB.insert(documents).values({
      fileType: 'custom/document',
      id: 'page',
      source: '',
      sourceType: 'api',
      title: 'Launch notes',
      totalCharCount: 1,
      totalLineCount: 1,
      userId,
    });

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result).toEqual({
      hiddenCount: 0,
      items: [
        {
          id: 'page',
          kind: 'document',
          referencedAt: expect.any(Date),
          sourceType: 'api',
          title: 'Launch notes',
        },
      ],
    });
  });

  it('names the agent whose documents hold an imported copy of the file', async () => {
    await addFile('f1');
    await serverDB.insert(agents).values([
      { id: 'a1', title: 'Research agent', userId },
      { id: 'a2', title: 'Removed it', userId },
    ]);
    const doc = {
      fileId: 'f1',
      fileType: 'application/pdf',
      source: 'files/f1.png',
      sourceType: 'file' as const,
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    };
    const associatedAt = new Date('2026-01-01T00:00:00Z');
    const importedAt = new Date('2026-02-01T00:00:00Z');
    // The agent holds the mirror (bound by `associateDocument`) and its own imported
    // copy (`importFile`); both are one place, dated by the latest binding.
    await serverDB.insert(documents).values([
      { ...doc, createdAt: new Date('2025-12-01T00:00:00Z'), id: 'mirror', title: 'f1.png' },
      { ...doc, createdAt: importedAt, id: 'copy', title: 'f1.png' },
      { ...doc, createdAt: importedAt, id: 'deleted-copy', title: 'f1.png' },
    ]);
    await serverDB.insert(agentDocuments).values([
      { agentId: 'a1', createdAt: associatedAt, documentId: 'mirror', userId },
      { agentId: 'a1', createdAt: importedAt, documentId: 'copy', userId },
      // A copy the other agent deleted no longer uses the file.
      { agentId: 'a2', deletedAt: importedAt, documentId: 'deleted-copy', userId },
    ]);

    const repo = new FileUsageRepository(serverDB, userId);

    expect(await repo.listUsages('f1')).toEqual({
      hiddenCount: 0,
      items: [
        {
          documentId: 'copy',
          id: 'a1',
          kind: 'agentDocument',
          referencedAt: importedAt,
          title: 'Research agent',
        },
      ],
    });
    expect(await repo.countUsages(['f1'])).toEqual({ f1: 1 });
  });

  it("hides another member's private topic and a topic in the recycle bin, counting both", async () => {
    await addFile('f1', { workspaceId });
    await addTopic('mine', { visibility: 'public', workspaceId });
    await addTopic('theirs', { owner: otherUserId, visibility: 'private', workspaceId });
    await addTopic('trashed', { isDeleted: true, visibility: 'public', workspaceId });
    await attachToMessage('f1', 'm1', 'mine', { workspaceId });
    await attachToMessage('f1', 'm2', 'theirs', { owner: otherUserId, workspaceId });
    await attachToMessage('f1', 'm3', 'trashed', { workspaceId });

    const result = await new FileUsageRepository(serverDB, userId, workspaceId).listUsages('f1');

    expect(result.items.map((usage) => usage.id)).toEqual(['mine']);
    expect(result.hiddenCount).toBe(2);
  });

  it('hides a reference left on a message in the recycle bin, counting it', async () => {
    await addFile('f1');
    await addTopic('t1');
    await attachToMessage('f1', 'm1', 't1');
    await serverDB.update(messages).set({ isDeleted: true }).where(eq(messages.id, 'm1'));

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result).toEqual({ hiddenCount: 1, items: [] });
  });

  it("hides an agent that belongs to another member's private group, counting it", async () => {
    await addFile('f1', { workspaceId });
    await serverDB.insert(chatGroups).values({
      id: 'g1',
      title: 'Private group',
      userId: otherUserId,
      visibility: 'private',
      workspaceId,
    } as typeof chatGroups.$inferInsert);
    await serverDB.insert(agents).values({
      id: 'a1',
      title: 'Group member',
      userId: otherUserId,
      virtual: true,
      visibility: 'public',
      workspaceId,
    } as typeof agents.$inferInsert);
    await serverDB
      .insert(chatGroupsAgents)
      .values({ agentId: 'a1', chatGroupId: 'g1', userId: otherUserId, workspaceId });
    await serverDB
      .insert(agentsFiles)
      .values({ agentId: 'a1', fileId: 'f1', userId: otherUserId, workspaceId });

    const result = await new FileUsageRepository(serverDB, userId, workspaceId).listUsages('f1');

    expect(result).toEqual({ hiddenCount: 1, items: [] });
  });

  it('opens a channel only to its active human members', async () => {
    await addFile('f1');
    await serverDB.insert(channels).values({ id: 'c1', title: 'design', userId });
    await serverDB.insert(channelMessages).values({
      channelId: 'c1',
      content: 'mock',
      id: '00000000-0000-4000-8000-000000000001',
      requestKey: 'k1',
      routingStatus: 'unassigned',
      sequence: 1,
      userId,
    });
    await serverDB.insert(channelMessageFiles).values({
      fileId: 'f1',
      messageId: '00000000-0000-4000-8000-000000000001',
      sortOrder: 0,
    });

    const outsider = await new FileUsageRepository(serverDB, userId).listUsages('f1');
    expect(outsider).toEqual({ hiddenCount: 1, items: [] });

    await serverDB
      .insert(channelMembers)
      .values({ actorType: 'user', channelId: 'c1', role: 'member', status: 'active', userId });
    const member = await new FileUsageRepository(serverDB, userId).listUsages('f1');
    expect(member).toEqual({
      hiddenCount: 0,
      items: [expect.objectContaining({ id: 'c1', kind: 'channel', title: 'design' })],
    });
  });

  it('names generated media by its generation topic and media type', async () => {
    await addFile('f1');
    await serverDB
      .insert(generationTopics)
      .values({ id: 'gt1', title: 'Moon coffee', type: 'image', userId });
    await serverDB.insert(generationBatches).values({
      generationTopicId: 'gt1',
      id: 'gb1',
      model: 'model',
      prompt: 'a dog drinking coffee on the moon',
      provider: 'provider',
      userId,
    });
    await serverDB
      .insert(generations)
      .values({ fileId: 'f1', generationBatchId: 'gb1', id: 'g1', userId });

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result.items).toEqual([
      {
        id: 'gt1',
        kind: 'generation',
        mediaType: 'image',
        referencedAt: expect.any(Date),
        title: 'Moon coffee',
      },
    ]);
  });

  it('counts a reference kind it does not name as hidden', async () => {
    await addFile('f1');
    const [acceptance] = await serverDB
      .insert(acceptances)
      .values({ subjectId: randomUUID(), subjectType: 'standalone', userId })
      .returning();
    const [run] = await serverDB
      .insert(verifyRuns)
      .values({ acceptanceId: acceptance.id, roundIndex: 1, userId })
      .returning();
    const [checkResult] = await serverDB
      .insert(verifyCheckResults)
      .values({ checkItemId: 'c1', userId, verifierType: 'agent', verifyRunId: run.id })
      .returning();
    await serverDB
      .insert(verifyEvidence)
      .values({ checkResultId: checkResult.id, fileId: 'f1', type: 'screenshot', userId });

    const result = await new FileUsageRepository(serverDB, userId).listUsages('f1');

    expect(result).toEqual({ hiddenCount: 1, items: [] });
  });
});

describe('FileUsageRepository.latestVisibleUsages', () => {
  it("names each file's place the caller can open, and leaves unused files out", async () => {
    await addFile('used', { workspaceId });
    await addFile('unused', { workspaceId });
    await addTopic('theirs', { owner: otherUserId, visibility: 'private', workspaceId });
    await attachToMessage('used', 'm1', 'theirs', { owner: otherUserId, workspaceId });
    await serverDB.insert(knowledgeBases).values({
      id: 'kb_team',
      name: 'Team library',
      userId,
      workspaceId,
    });
    await serverDB
      .insert(knowledgeBaseFiles)
      .values({ fileId: 'used', knowledgeBaseId: 'kb_team', userId, workspaceId });

    const latest = await new FileUsageRepository(serverDB, userId, workspaceId).latestVisibleUsages(
      ['used', 'unused'],
    );

    expect(latest).toEqual({
      used: expect.objectContaining({ id: 'kb_team', kind: 'knowledgeBase' }),
    });
  });
});

describe('FileUsageRepository.countUsages', () => {
  it('counts places per file, hidden ones included, and leaves unused files out', async () => {
    await addFile('used', { workspaceId });
    await addFile('unused', { workspaceId });
    await addTopic('theirs', { owner: otherUserId, visibility: 'private', workspaceId });
    await addTopic('mine', { visibility: 'public', workspaceId });
    await attachToMessage('used', 'm1', 'theirs', { owner: otherUserId, workspaceId });
    await attachToMessage('used', 'm2', 'mine', { workspaceId });
    await attachToMessage('used', 'm3', 'mine', { workspaceId });
    await serverDB.insert(meetings).values({
      audioFileId: 'used',
      platform: 'desktop',
      realtimeProvider: 'none',
      refineProvider: 'cloud',
      title: 'Weekly sync',
      userId,
      workspaceId,
    });

    const counts = await new FileUsageRepository(serverDB, userId, workspaceId).countUsages([
      'used',
      'unused',
      'used',
    ]);

    expect(counts).toEqual({ used: 3 });
  });

  it('returns nothing for no files', async () => {
    expect(await new FileUsageRepository(serverDB, userId).countUsages([])).toEqual({});
  });
});
