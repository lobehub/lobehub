// @vitest-environment node
import { agents, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';
import { DocumentService } from '@/server/services/document';

import { agentDocumentsRuntime } from '../agentDocuments';

vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
// No object storage in tests; these cases only read and write documents.
vi.mock('@/server/services/file', () => ({ FileService: class {} }));

const db: LobeChatDatabase = await getTestDB();
const userId = 'merged-library-user';
const strangerId = 'merged-library-stranger';
const agentId = 'agt_merged_library';
const context = { agentId };

const documents = new DocumentService(db, userId);
const createRuntime = (extra: Record<string, unknown> = {}) =>
  agentDocumentsRuntime.factory({
    agentId,
    serverDB: db,
    toolManifestMap: {},
    userId,
    ...extra,
  } as any) as any;

let spaceId: string;
let teamId: string;

const clear = async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, strangerId));
};

beforeEach(async () => {
  await clear();
  await db.insert(users).values([{ id: userId }, { id: strangerId }]);
  await db.insert(agents).values({ id: agentId, title: 'Researcher', userId });
  spaceId = (await new AgentSpaceRepository(db, userId).ensure(agentId))!;
  teamId = (await new KnowledgeBaseModel(db, userId).create({ name: 'Team' }))!.id;
});

afterEach(clear);

describe('the documents tool across libraries', () => {
  it("reads and edits a page of the agent's own library that the user wrote", async () => {
    const page = await documents.createDocument({
      content: 'Churn fell to 2.1%',
      knowledgeBaseId: spaceId,
      title: 'Q4 churn',
    });
    const runtime = await createRuntime();

    const read = await runtime.readDocument({ format: 'markdown', id: page.id }, context);
    expect(read).toMatchObject({ content: expect.stringContaining('2.1%'), success: true });
    expect(read.state.source).toBeUndefined();

    const renamed = await runtime.renameDocument({ id: page.id, newTitle: 'Q4' }, context);
    expect(renamed.success).toBe(true);
  });

  it('creates, lists, reads and edits in another knowledge base', async () => {
    const runtime = await createRuntime();

    const created = await runtime.createDocument(
      { content: 'Ship on Friday', knowledgeBaseId: teamId, title: 'Release plan' },
      context,
    );
    const id = created.state.documentId;

    const listed = await runtime.listDocuments(
      { knowledgeBaseId: teamId, titleContains: 'release' },
      context,
    );
    expect(listed.state.documents).toHaveLength(1);
    const missed = await runtime.listDocuments(
      { knowledgeBaseId: teamId, titleContains: 'budget' },
      context,
    );
    expect(missed.state.documents).toHaveLength(0);
    // It is the team's document, not one of the agent's own.
    const mine = await runtime.listDocuments({}, context);
    expect(mine.state.documents).toHaveLength(0);

    const edited = await runtime.replaceDocumentContent({ content: 'Ship on Monday', id }, context);
    expect(edited.success).toBe(true);
    const read = await runtime.readDocument({ id }, context);
    expect(read.content).toContain('Ship on Monday');
    expect(read.state).toMatchObject({ source: 'library', title: 'Release plan' });
  });

  it('moves a folder with what is in it inside another knowledge base', async () => {
    const folder = (title: string) =>
      documents.createDocument({ fileType: 'custom/folder', knowledgeBaseId: teamId, title });
    const [reports, archive] = [await folder('Reports'), await folder('Archive')];
    const page = await documents.createDocument({
      content: 'Q4',
      knowledgeBaseId: teamId,
      parentId: reports.id,
      title: 'Q4',
    });
    const runtime = await createRuntime();

    const moved = await runtime.moveDocuments({ ids: [reports.id], parentId: archive.id }, context);
    expect(moved).toMatchObject({ state: { failedCount: 0, movedCount: 1 }, success: true });
    expect((await documents.getDocumentById(reports.id))?.parentId).toBe(archive.id);
    expect((await documents.getDocumentById(page.id))?.parentId).toBe(reports.id);

    const looped = await runtime.moveDocuments(
      { ids: [archive.id], parentId: reports.id },
      context,
    );
    expect(looped.success).toBe(false);
  });

  it('tells pages with the same name apart by folder in another knowledge base', async () => {
    const folder = (title: string, knowledgeBaseId = teamId) =>
      documents.createDocument({ fileType: 'custom/folder', knowledgeBaseId, title });
    const page = (parentId: string) =>
      documents.createDocument({
        content: 'Limits',
        knowledgeBaseId: teamId,
        parentId,
        title: 'rest.md',
      });
    const [binance, okx] = [await folder('binance'), await folder('okx')];
    const [first] = [await page(binance.id), await page(okx.id)];
    const runtime = await createRuntime();

    const all = await runtime.listDocuments({ knowledgeBaseId: teamId }, context);
    expect(all.content).toContain('| binance/rest.md |');
    expect(all.content).toContain('| okx/rest.md |');

    const inFolder = await runtime.listDocuments(
      { knowledgeBaseId: teamId, parentId: binance.id },
      context,
    );
    expect(inFolder.state.documents).toMatchObject([{ id: first.id }]);

    const read = await runtime.readDocument({ id: first.id }, context);
    expect(read.content).toContain('path="binance/rest.md"');

    const foreign = await folder('elsewhere', spaceId);
    const refused = await runtime.listDocuments(
      { knowledgeBaseId: teamId, parentId: foreign.id },
      context,
    );
    expect(refused.success).toBe(false);
    expect(refused.content).not.toContain('viewKnowledgeBase');
  });

  it('does not read back a page that was deleted from its library', async () => {
    const page = await documents.createDocument({
      content: 'Secret',
      knowledgeBaseId: spaceId,
      title: 'Old',
    });
    await documents.deleteDocument(page.id);
    const runtime = await createRuntime();

    const read = await runtime.readDocument({ id: page.id }, context);
    expect(read).toEqual({ content: `Document not found: ${page.id}`, success: false });
  });

  it("does not reach another user's document", async () => {
    const other = new DocumentService(db, strangerId);
    const otherLibrary = await new KnowledgeBaseModel(db, strangerId).create({ name: 'Private' });
    const page = await other.createDocument({
      content: 'Not yours',
      knowledgeBaseId: otherLibrary!.id,
      title: 'Private',
    });
    const runtime = await createRuntime();

    for (const result of [
      await runtime.readDocument({ id: page.id }, context),
      await runtime.replaceDocumentContent({ content: 'x', id: page.id }, context),
      await runtime.listDocuments({ knowledgeBaseId: otherLibrary!.id }, context),
    ]) {
      expect(result.success).toBe(false);
      expect(result.content).not.toContain('Not yours');
    }
  });

  it('gives a share visitor no knowledge-base API at all', async () => {
    const runtime = await createRuntime({
      agentShareVisitor: { shareId: 'share_1', visitorUserId: strangerId },
      topicId: 'tpc_1',
    });

    for (const api of ['searchKnowledgeBase', 'listKnowledgeBases', 'listFiles', 'getFileDetail'])
      expect(runtime[api]).toBeUndefined();
  });
});
