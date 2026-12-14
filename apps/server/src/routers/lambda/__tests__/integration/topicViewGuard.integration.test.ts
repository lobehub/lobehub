// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, messages, topics, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as WorkspacePermission from '@/server/services/workspacePermission';

import { agentDocumentRouter } from '../../agentDocument';
import { agentEvalExternalRouter } from '../../agentEvalExternal';
import { agentTraceRouter } from '../../agentTrace';
import { messageRouter } from '../../message';
import { notebookRouter } from '../../notebook';
import { threadRouter } from '../../thread';
import { topicRouter } from '../../topic';
import { userMemoriesRouter } from '../../userMemories';
import { cleanupTestUser, createTestUser } from './setup';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFileAccessUrl: vi.fn().mockResolvedValue('mock-url') };
  }),
}));

// Every member holds the workspace's read capability, so only the resource's
// own visibility (private agent, private topic) can refuse a read here.
vi.mock('@/server/services/workspacePermission', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspacePermission>()),
  getWorkspaceScopedPermissionMatches: vi.fn(async () => ({
    hasAllScope: true,
    hasOwnerScope: true,
  })),
  resolveWorkspaceGrantedPermissions: vi.fn(async () => []),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const FORBIDDEN = expect.objectContaining({ code: 'FORBIDDEN' });

/**
 * Workspace ownership matches every member's topics and messages, so every
 * read that takes a caller-supplied topic id must check `view` on that topic
 * before returning anything from it.
 */
describe('topic-scoped reads honor topic view access', () => {
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;
  let privateAgentId: string;
  let memberAgentId: string;
  let hiddenTopicId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    memberId = await createTestUser(testDB);
    workspaceId = `ws-topic-guard-${ownerId}`;
    privateAgentId = `agt-private-${ownerId}`;
    memberAgentId = `agt-member-${memberId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    await testDB.insert(agents).values([
      { id: privateAgentId, userId: ownerId, visibility: 'private', workspaceId },
      { id: memberAgentId, userId: memberId, visibility: 'public', workspaceId },
    ]);
    const [topic] = await testDB
      .insert(topics)
      .values({ agentId: privateAgentId, title: 'secret plan', userId: ownerId, workspaceId })
      .returning();
    hiddenTopicId = topic.id;
    await testDB.insert(messages).values({
      agentId: privateAgentId,
      content: 'secret question',
      role: 'user',
      topicId: hiddenTopicId,
      userId: ownerId,
      workspaceId,
    });
  });

  afterEach(async () => {
    await testDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await cleanupTestUser(testDB, ownerId);
    await cleanupTestUser(testDB, memberId);
  });

  const asMember = () => ({ userId: memberId, workspaceId }) as any;

  it.each([
    [
      'message.listAll',
      () => messageRouter.createCaller(asMember()).listAll({ topicId: hiddenTopicId }),
    ],
    [
      'message.count',
      () => messageRouter.createCaller(asMember()).count({ topicId: hiddenTopicId }),
    ],
    [
      'message.countByTopic',
      () => messageRouter.createCaller(asMember()).countByTopic({ topicId: hiddenTopicId }),
    ],
    [
      'message.topicStats',
      () => messageRouter.createCaller(asMember()).topicStats({ topicId: hiddenTopicId }),
    ],
    [
      'message.diagnoseTopic',
      () => messageRouter.createCaller(asMember()).diagnoseTopic({ topicId: hiddenTopicId }),
    ],
    [
      'message.repairTopic',
      () => messageRouter.createCaller(asMember()).repairTopic({ topicId: hiddenTopicId }),
    ],
    [
      'notebook.listDocuments',
      () => notebookRouter.createCaller(asMember()).listDocuments({ topicId: hiddenTopicId }),
    ],
    [
      'thread.getThreads',
      () => threadRouter.createCaller(asMember()).getThreads({ topicId: hiddenTopicId }),
    ],
    [
      'agentTrace.listOperations',
      () => agentTraceRouter.createCaller(asMember()).listOperations({ topicId: hiddenTopicId }),
    ],
    [
      'agentEvalExternal.messagesList',
      () =>
        agentEvalExternalRouter.createCaller(asMember()).messagesList({ topicId: hiddenTopicId }),
    ],
    [
      'agentEvalExternal.threadsList',
      () =>
        agentEvalExternalRouter.createCaller(asMember()).threadsList({ topicId: hiddenTopicId }),
    ],
    [
      'topic.getShareInfo',
      () => topicRouter.createCaller(asMember()).getShareInfo({ topicId: hiddenTopicId }),
    ],
    [
      'userMemories.retrieveMemoryForTopic',
      () =>
        userMemoriesRouter
          .createCaller(asMember())
          .retrieveMemoryForTopic({ topicId: hiddenTopicId }),
    ],
    [
      'agentDocument.createForTopic',
      () =>
        agentDocumentRouter.createCaller(asMember()).createForTopic({
          agentId: memberAgentId,
          content: 'copied',
          title: '',
          topicId: hiddenTopicId,
        }),
    ],
  ])("%s refuses a topic under another member's private agent", async (_name, call) => {
    await expect(call()).rejects.toThrow(FORBIDDEN);
  });

  it("refuses another member's private topic even without a private agent", async () => {
    await testDB
      .update(topics)
      .set({ agentId: memberAgentId, visibility: 'private' })
      .where(eq(topics.id, hiddenTopicId));

    await expect(
      messageRouter.createCaller(asMember()).listAll({ topicId: hiddenTopicId }),
    ).rejects.toThrow(FORBIDDEN);
  });

  it("drops another member's private-agent messages from an unfiltered listing", async () => {
    await testDB.insert(messages).values({
      agentId: memberAgentId,
      content: 'my own note',
      role: 'user',
      userId: memberId,
      workspaceId,
    });

    const rows = await messageRouter.createCaller(asMember()).listAll();

    expect(rows.map((row) => row.content)).toEqual(['my own note']);
  });

  it("decides an unfiltered message list by each row's topic visibility before its agent", async () => {
    // Under the owner's private agent: a public topic opens its messages, a
    // private topic keeps them out. Both verdicts come from the topic fields
    // joined per row, not from the agent the message names.
    await testDB.update(topics).set({ visibility: 'public' }).where(eq(topics.id, hiddenTopicId));
    const [privateTopic] = await testDB
      .insert(topics)
      .values({
        agentId: privateAgentId,
        title: 'private plan',
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      })
      .returning();
    await testDB.insert(messages).values({
      agentId: privateAgentId,
      content: 'private question',
      role: 'user',
      topicId: privateTopic.id,
      userId: ownerId,
      workspaceId,
    });

    const rows = await messageRouter.createCaller(asMember()).listAll();

    expect(rows.map((row) => row.content)).toEqual(['secret question']);
    expect(rows.every((row) => !('topic' in row))).toBe(true);
  });

  it('still lets the owner read their own topic', async () => {
    const owner = messageRouter.createCaller({ userId: ownerId, workspaceId } as any);

    const rows = await owner.listAll({ topicId: hiddenTopicId });

    expect(rows.map((row) => row.content)).toEqual(['secret question']);
  });
});
