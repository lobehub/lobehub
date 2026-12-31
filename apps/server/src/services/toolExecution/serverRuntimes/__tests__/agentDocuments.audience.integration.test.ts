// @vitest-environment node
import { agents, documents, knowledgeBases, users } from '@lobechat/database/schemas';
import type { ChatTopicBotContext } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';
import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';
import { findRevokedDocumentReads } from '@/server/services/agentDocuments/revokedReads';

import { agentDocumentsRuntime } from '../agentDocuments';
import { attachmentsRuntime } from '../attachments';
import { knowledgeBaseRuntime } from '../knowledgeBase';
import { notebookRuntime } from '../notebook';

const mocks = vi.hoisted(() => ({ search: vi.fn() }));

vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
// No object storage, embedding provider or search index in tests; the rows are real.
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
vi.mock('@/database/models/chunk', () => ({
  ChunkModel: class {
    semanticSearchForChat = async () => [];
  },
}));
vi.mock('@/server/services/knowledgeBase/fileEmbeddingModel', () => ({
  resolveFileEmbeddingModel: async () => ({ model: 'embedding', provider: 'openai' }),
}));
vi.mock('@/server/modules/ModelRuntime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  initModelRuntimeFromDB: async () => ({ embeddings: async () => [[0]] }),
}));
vi.mock('@/server/services/ftsSearch', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createFtsSearchRepo: async () => ({ searchKnowledgeBaseDocuments: mocks.search }),
}));

const db: LobeChatDatabase = await getTestDB();
const userId = 'document-audience-user';
const agentId = 'agt_document_audience';
const context = { agentId };

const bot = (overrides: Partial<ChatTopicBotContext>): ChatTopicBotContext => ({
  applicationId: 'app',
  isOwner: false,
  platform: 'feishu',
  platformThreadId: 'thread',
  senderExternalUserId: 'sender',
  ...overrides,
});
const ownerInDirectMessage = bot({ isDirectMessage: true, isOwner: true });
const ownerInGroup = bot({ isOwner: true });
const strangerInDirectMessage = bot({ isDirectMessage: true });

const runContext = (botContext?: ChatTopicBotContext) =>
  ({ agentId, botContext, serverDB: db, toolManifestMap: {}, userId }) as any;
const documentsTool = (botContext?: ChatTopicBotContext) =>
  agentDocumentsRuntime.factory(runContext(botContext)) as any;
const knowledgeTool = (botContext?: ChatTopicBotContext) =>
  knowledgeBaseRuntime.factory(runContext(botContext)) as any;

const clear = () => db.delete(users).where(eq(users.id, userId));

let secret: { agentDocumentId: string; documentId: string };
let spaceId: string;

beforeEach(async () => {
  await clear();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, title: 'Assistant', userId });
  spaceId = (await new AgentSpaceRepository(db, userId).ensure(agentId))!;

  const tool = await documentsTool();
  const created = await tool.createDocument(
    { content: 'The budget is 40k', title: 'Decisions' },
    context,
  );
  secret = created.state;
  await tool.updateLoadRule({ id: secret.agentDocumentId, rule: { mode: 'always' } }, context);
  mocks.search.mockResolvedValue([
    { documentId: secret.documentId, snippet: 'The budget is 40k', title: 'Decisions' },
  ]);
});

afterEach(async () => {
  vi.clearAllMocks();
  await clear();
});

describe('a private agent document', () => {
  it('works in LobeHub and in a direct message of the owner', async () => {
    for (const botContext of [undefined, ownerInDirectMessage]) {
      const tool = await documentsTool(botContext);

      const read = await tool.readDocument({ id: secret.agentDocumentId }, context);
      expect(read).toMatchObject({ content: expect.stringContaining('40k'), success: true });
      const listed = await tool.listDocuments({}, context);
      expect(listed.content).toContain('Decisions');
      const found = await tool.searchKnowledgeBase({ query: 'budget' }, context);
      expect(found.content).toContain('40k');
    }
  });

  it.each([
    ['the owner asks in a group', ownerInGroup],
    ['someone else messages the bot', strangerInDirectMessage],
  ])('cannot be read, listed, searched or changed when %s', async (_, botContext) => {
    const tool = await documentsTool(botContext);
    const knowledge = await knowledgeTool(botContext);
    const ids = [secret.agentDocumentId, secret.documentId, 'Decisions'];

    const refused = [
      ...(await Promise.all(ids.map((id) => tool.readDocument({ id }, context)))),
      await tool.replaceDocumentContent({ content: 'x', id: secret.documentId }, context),
      await tool.renameDocument({ id: secret.agentDocumentId, newTitle: 'x' }, context),
      await tool.updateLoadRule({ id: secret.agentDocumentId, rule: { audience: 'all' } }, context),
      await knowledge.updateDocument({ content: 'x', documentId: secret.documentId }),
      await knowledge.removeFiles({ fileIds: [secret.documentId], knowledgeBaseId: spaceId }),
    ];
    for (const result of refused) {
      expect(result.success).toBe(false);
      expect(result.content).not.toContain('40k');
    }

    const seen = [
      await tool.listDocuments({}, context),
      await tool.searchKnowledgeBase({ query: 'budget' }, context),
      await knowledge.readKnowledge({ fileIds: [secret.documentId] }),
      await knowledge.viewKnowledgeBase({ id: spaceId }),
      await knowledge.listFiles({}),
      await knowledge.searchKnowledgeBase({ query: 'budget' }),
    ];
    for (const result of seen) {
      expect(result.content).not.toContain('40k');
      expect(result.content).not.toContain('Decisions');
    }

    // Nothing above reached the document.
    const read = await (await documentsTool()).readDocument({ id: secret.documentId }, context);
    expect(read.content).toContain('40k');
  });

  it('opens to groups once its audience is widened', async () => {
    const widened = await (
      await documentsTool()
    ).updateLoadRule({ id: secret.agentDocumentId, rule: { audience: 'all' } }, context);
    expect(widened).toMatchObject({ state: { audience: 'all', policyLoad: 'always' } });

    const read = await (
      await documentsTool(ownerInGroup)
    ).readDocument({ id: secret.documentId }, context);
    expect(read.content).toContain('40k');
  });

  it('tells the agent in a group that the document will leave the group', async () => {
    const tool = await documentsTool(ownerInGroup);
    const created = await tool.createDocument(
      { content: 'Reply in rhyme', title: 'Tone' },
      context,
    );

    const updated = await tool.updateLoadRule(
      { id: created.state.agentDocumentId, rule: { mode: 'always' } },
      context,
    );

    expect(updated).toMatchObject({ state: { audience: 'private' }, success: true });
    expect(updated.content).toContain('In group chats');
  });

  it('withholds what a group read before, by every route, and nothing in LobeHub', async () => {
    // In a library of the user, `readKnowledge` results outlive the agent's own binding.
    await db.insert(knowledgeBases).values({ id: 'kb_audience', name: 'Finance', userId });
    await db
      .update(documents)
      .set({ knowledgeBaseId: 'kb_audience' })
      .where(eq(documents.id, secret.documentId));
    const revoked = (botContext?: ChatTopicBotContext) =>
      findRevokedDocumentReads(
        new AgentDocumentModel(
          db,
          userId,
          undefined,
          resolveConversationDocumentScope({ botContext }),
        ),
        agentId,
        [secret.documentId, secret.agentDocumentId],
      );

    // `agentDocumentReadIds` would leave earlier `readKnowledge` results in place.
    expect(await revoked(ownerInGroup)).toEqual({
      agentDocumentReadIds: [],
      documentIds: [secret.documentId, secret.agentDocumentId].sort(),
    });
    expect(await revoked(ownerInDirectMessage)).toEqual({
      agentDocumentReadIds: [],
      documentIds: [],
    });
  });

  it.each([
    ['the owner', ownerInDirectMessage, true],
    ['a group', ownerInGroup, false],
  ])('answers the tools that take any document id: %s', async (_, botContext, allowed) => {
    const attachments = attachmentsRuntime.factory(runContext(botContext)) as any;
    const notebook = notebookRuntime.factory(runContext(botContext)) as any;

    for (const result of [
      await attachments.readAttachment({ fileId: secret.documentId }),
      await notebook.getDocument({ id: secret.documentId }),
      await notebook.updateDocument({
        append: true,
        content: 'and nothing else',
        id: secret.documentId,
      }),
    ]) {
      expect(result.success).toBe(allowed);
      if (!allowed) expect(result.content).not.toContain('40k');
    }
  });

  it('keeps a group from deleting a library that holds it', async () => {
    await db.insert(knowledgeBases).values({ id: 'kb_audience', name: 'Finance', userId });
    await db
      .update(documents)
      .set({ knowledgeBaseId: 'kb_audience' })
      .where(eq(documents.id, secret.documentId));

    const refused = await (
      await knowledgeTool(ownerInGroup)
    ).deleteKnowledgeBase({ id: 'kb_audience' });
    expect(refused.success).toBe(false);
    expect(refused.content).toContain('cannot be deleted from this conversation');

    const deleted = await (await knowledgeTool()).deleteKnowledgeBase({ id: 'kb_audience' });
    expect(deleted.success).toBe(true);
  });

  describe('between documents the group can see', () => {
    const create = async (title: string, parentId?: string) =>
      (await (await documentsTool()).createDocument({ content: title, parentId, title }, context))
        .state as { agentDocumentId: string; documentId: string };

    it('still stops a move that would close a loop', async () => {
      const top = await create('Top');
      const tool = await documentsTool();
      await tool.moveDocuments(
        { ids: [secret.agentDocumentId], parentId: top.documentId },
        context,
      );
      const bottom = await create('Bottom', secret.documentId);

      const moved = await (
        await documentsTool(ownerInGroup)
      ).moveDocuments({ ids: [top.agentDocumentId], parentId: bottom.documentId }, context);

      expect(moved.content).toContain('one of its descendants');
      const model = new AgentDocumentModel(db, userId);
      expect((await model.findById(top.agentDocumentId))?.parentId).toBeNull();
    });

    it('is not stranded when the group removes its parent', async () => {
      const top = await create('Top');
      await (
        await documentsTool()
      ).moveDocuments({ ids: [secret.agentDocumentId], parentId: top.documentId }, context);

      const group = await documentsTool(ownerInGroup);
      for (const withChildren of [false, true]) {
        await expect(
          group.removeDocument({ id: top.agentDocumentId, withChildren }, context),
        ).rejects.toThrow('"Top" cannot be removed from this conversation');
      }

      const model = new AgentDocumentModel(db, userId);
      expect(await model.findById(top.agentDocumentId)).toBeDefined();
      expect(await model.findById(secret.agentDocumentId)).toBeDefined();
    });
  });
});
