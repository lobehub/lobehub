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
    expect(read.success).toBe(false);
    expect(read.content).toContain(`Document not found: ${page.id}`);
    expect(read.content).not.toContain('Secret');
  });

  describe('an id with no document', () => {
    const miscopy = (id: string) => `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`;
    const create = async (title: string, content: string) => {
      const runtime = await createRuntime();
      const { state } = await runtime.createDocument({ content, title }, context);
      return { ...state, runtime } as {
        agentDocumentId: string;
        documentId: string;
        runtime: any;
      };
    };

    it('reads the document a miscopied id, a link or a title means', async () => {
      const { agentDocumentId, documentId, runtime } = await create('Weekly plan', 'Ship Friday');

      for (const id of [
        miscopy(agentDocumentId),
        agentDocumentId.slice(0, 13),
        miscopy(documentId),
        `"${agentDocumentId}"`,
        `https://app.lobehub.com/agent/${agentId}/docs/${documentId.replace('docs_', '')}`,
        'weekly plan',
      ]) {
        const read = await runtime.readDocument({ format: 'markdown', id }, context);
        expect(read).toMatchObject({
          content: expect.stringContaining('Ship Friday'),
          state: { id: agentDocumentId },
          success: true,
        });
      }

      const miscopied = miscopy(agentDocumentId);
      const read = await runtime.readDocument({ id: miscopied }, context);
      expect(read.content).toContain(`No document has the id "${miscopied}"`);
      expect(read.state.requestedId).toBe(miscopied);
    });

    it('never writes to a guess, but names the document', async () => {
      const { agentDocumentId, runtime } = await create('Weekly plan', 'Ship Friday');
      const id = miscopy(agentDocumentId);

      for (const result of [
        await runtime.replaceDocumentContent({ content: 'x', id }, context),
        await runtime.renameDocument({ id, newTitle: 'x' }, context),
        await runtime.removeDocument({ id }, context),
      ]) {
        expect(result.success).toBe(false);
        expect(result.content).toContain(`Did you mean "Weekly plan" (id: ${agentDocumentId})?`);
      }
      const read = await runtime.readDocument({ format: 'markdown', id: agentDocumentId }, context);
      expect(read.content).toContain('Ship Friday');
    });

    it('lists the candidates when a title is not unique', async () => {
      const first = await create('Weekly plan', 'one');
      const second = await create('Weekly plan', 'two');

      const read = await first.runtime.readDocument({ id: 'Weekly plan' }, context);

      expect(read.success).toBe(false);
      expect(read.content).toContain(first.agentDocumentId);
      expect(read.content).toContain(second.agentDocumentId);
    });

    it('says a document was deleted, and takes removing it again as done', async () => {
      const { agentDocumentId, documentId, runtime } = await create('Old', 'Secret');
      await runtime.removeDocument({ id: agentDocumentId }, context);

      for (const id of [agentDocumentId, documentId]) {
        const read = await runtime.readDocument({ id }, context);
        expect(read.success).toBe(false);
        expect(read.content).toContain('It was deleted from your documents');
        expect(read.content).not.toContain('Secret');

        const removed = await runtime.removeDocument({ id }, context);
        expect(removed).toMatchObject({ state: { deleted: true }, success: true });
        // Nothing was deleted by this call, so there is no document to register.
        expect(removed.state.documentId).toBeUndefined();
      }
    });

    it("does not tell another agent's document from one that never existed", async () => {
      const { agentDocumentId, runtime } = await create('Mine only', 'Secret');
      await db.insert(agents).values({ id: 'agt_merged_library_2', title: 'Other', userId });
      const other = { agentId: 'agt_merged_library_2' };

      const read = await runtime.readDocument({ id: agentDocumentId }, other);
      const typo = await runtime.readDocument({ id: miscopy(agentDocumentId) }, other);
      const title = await runtime.readDocument({ id: 'Mine only' }, other);
      const never = await runtime.readDocument(
        { id: '00000000-0000-4000-8000-000000000000' },
        other,
      );

      const shape = ({ content }: { content: string }) => content.replace(/^[^.]*\./, '');
      for (const result of [read, typo, title]) {
        expect(result.success).toBe(false);
        expect(shape(result)).toBe(shape(never));
      }
    });
  });

  it('keeps a new document at the root when its parent is gone', async () => {
    const runtime = await createRuntime();

    const created = await runtime.createDocument(
      { content: 'Long report', parentId: 'docs_gone', title: 'Report' },
      context,
    );

    expect(created.success).toBe(true);
    expect(created.content).toContain('Parent not found: docs_gone');
    expect(created.content).toContain(
      `moveDocuments with ids=["${created.state.agentDocumentId}"]`,
    );
    const listed = await runtime.listDocuments({}, context);
    expect(listed.state.documents).toMatchObject([{ parentId: null, title: 'Report' }]);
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
