// @vitest-environment node
import {
  agentDocuments,
  agents,
  documents,
  files,
  knowledgeBases,
  users,
  workspaces,
} from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';

import { DocumentService } from '../document';
import { createFtsSearchRepo } from '../ftsSearch';
import { KnowledgeBaseSearchService } from '../knowledgeBase';
import {
  AGENT_SPACE_DOCUMENT_CANNOT_LEAVE,
  assertDocumentsMayLeaveLibrary,
  fileIntoLibrary,
} from './index';

vi.mock('@/server/services/ftsSearch', () => ({ createFtsSearchRepo: vi.fn() }));
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));

const db: LobeChatDatabase = await getTestDB();
const userId = 'agent-library-user';
const agentId = 'agt_library';
const ctx = { db, userId };

const service = new DocumentService(db, userId);
const libraries = new KnowledgeBaseModel(db, userId);
const agentReads = (documentId: string) =>
  new AgentDocumentModel(db, userId).findByDocumentId(agentId, documentId);

let spaceId: string;

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, title: 'Researcher', userId });
  spaceId = (await new AgentSpaceRepository(db, userId).ensure(agentId))!;
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe("an agent's library", () => {
  it('gives the agent a page the user writes there, and takes it back recoverably', async () => {
    const page = await service.createDocument({
      content: 'Churn fell to 2.1%',
      knowledgeBaseId: spaceId,
      title: 'Q4 churn',
    });
    await expect(agentReads(page.id)).resolves.toMatchObject({ content: 'Churn fell to 2.1%' });

    await service.deleteDocument(page.id);

    await expect(agentReads(page.id)).resolves.toBeUndefined();
    await expect(
      db.select({ content: documents.content }).from(documents).where(eq(documents.id, page.id)),
    ).resolves.toEqual([{ content: 'Churn fell to 2.1%' }]);
  });

  it('trashes a folder together with everything in it', async () => {
    const folder = await service.createDocument({
      fileType: 'custom/folder',
      knowledgeBaseId: spaceId,
      title: 'Reports',
    });
    const page = await service.createDocument({
      knowledgeBaseId: spaceId,
      parentId: folder.id,
      title: 'Nested',
    });

    await service.deleteDocument(folder.id);

    await expect(agentReads(folder.id)).resolves.toBeUndefined();
    await expect(agentReads(page.id)).resolves.toBeUndefined();
  });

  it('deletes the uploads of a trashed folder but keeps its pages restorable', async () => {
    const folder = await service.createDocument({
      fileType: 'custom/folder',
      knowledgeBaseId: spaceId,
      title: 'Reports',
    });
    const page = await service.createDocument({
      content: 'Keep me',
      knowledgeBaseId: spaceId,
      parentId: folder.id,
      title: 'Nested',
    });
    const upload = { fileType: 'image/png', size: 1, url: 'internal://upload', userId };
    // The second one is parsed, so it also has a page derived from it.
    await db.insert(files).values([
      { ...upload, id: 'file_image', name: 'chart.png', parentId: folder.id },
      { ...upload, id: 'file_pdf', name: 'report.pdf', parentId: folder.id },
    ]);
    await db.insert(documents).values({
      fileId: 'file_pdf',
      fileType: 'application/pdf',
      id: 'docs_library_pdf',
      knowledgeBaseId: spaceId,
      parentId: folder.id,
      source: 'internal://upload',
      sourceType: 'file',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    });

    await service.deleteDocument(folder.id);

    await expect(
      db.select({ id: files.id }).from(files).where(eq(files.parentId, folder.id)),
    ).resolves.toEqual([{ id: page.fileId }]);
    await expect(
      db
        .select({ content: documents.content, id: documents.id })
        .from(documents)
        .where(eq(documents.parentId, folder.id)),
    ).resolves.toEqual([{ content: 'Keep me', id: page.id }]);
  });

  it("moves other members' items out of a trashed folder to the root", async () => {
    const workspaceId = 'agent-library-workspace';
    const colleagueId = 'agent-library-colleague';
    await db.insert(users).values({ id: colleagueId });
    try {
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
      await db
        .insert(agents)
        .values({ id: 'agt_team', title: 'Team', userId, visibility: 'public', workspaceId });
      const teamSpaceId = (await new AgentSpaceRepository(db, userId, workspaceId).ensure(
        'agt_team',
      ))!;
      const team = new DocumentService(db, userId, workspaceId);
      const folder = await team.createDocument({
        fileType: 'custom/folder',
        knowledgeBaseId: teamSpaceId,
        title: 'Shared',
        visibility: 'public',
      });
      const theirs = await new DocumentService(db, colleagueId, workspaceId).createDocument({
        knowledgeBaseId: teamSpaceId,
        parentId: folder.id,
        title: 'Theirs',
        visibility: 'public',
      });

      await team.deleteDocument(folder.id, { restrictToCreator: true });

      await expect(
        db
          .select({ file: files.parentId, page: documents.parentId })
          .from(documents)
          .innerJoin(files, eq(files.id, documents.fileId))
          .where(eq(documents.id, theirs.id)),
      ).resolves.toEqual([{ file: null, page: null }]);
    } finally {
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await db.delete(users).where(eq(users.id, colleagueId));
    }
  });

  it("does not find a deleted page in the library's search, even if another agent reads it", async () => {
    await db.insert(agents).values({ id: 'agt_reader', title: 'Reader', userId });
    const write = (title: string) =>
      service.createDocument({ content: 'Churn fell to 2.1%', knowledgeBaseId: spaceId, title });
    const [deleted, kept] = [await write('Deleted'), await write('Kept')];
    await db
      .insert(agentDocuments)
      .values({ agentId: 'agt_reader', documentId: deleted.id, userId });
    // The index is not told about the trash, so it keeps returning both.
    vi.mocked(createFtsSearchRepo).mockResolvedValue({
      searchKnowledgeBaseDocuments: async () =>
        [deleted, kept].map(({ id }) => ({ documentId: id, knowledgeBaseId: spaceId })),
    } as any);
    const search = async () => {
      const { documents: found } = await new KnowledgeBaseSearchService(
        db,
        userId,
      ).semanticSearchForChat({ knowledgeIds: [spaceId], query: 'churn' });
      return found.map(({ documentId }) => documentId);
    };
    await expect(search()).resolves.toEqual([deleted.id, kept.id]);

    await service.deleteDocument(deleted.id);

    await expect(search()).resolves.toEqual([kept.id]);
  });

  it('still deletes for good in an ordinary library', async () => {
    const [mine] = await db
      .insert(knowledgeBases)
      .values({ name: 'Mine', userId })
      .returning({ id: knowledgeBases.id });
    const page = await service.createDocument({ knowledgeBaseId: mine.id, title: 'Draft' });

    await service.deleteDocument(page.id);

    await expect(
      db.select({ id: documents.id }).from(documents).where(eq(documents.id, page.id)),
    ).resolves.toEqual([]);
  });

  it('takes documents in, but does not let them out', async () => {
    const [mine] = await db
      .insert(knowledgeBases)
      .values({ name: 'Mine', userId })
      .returning({ id: knowledgeBases.id });
    const page = await service.createDocument({ content: 'Brief', title: 'Brief' });
    const file = (knowledgeBaseId: string) =>
      fileIntoLibrary(ctx, { ids: [page.id], knowledgeBaseId }, () =>
        libraries.addFilesToKnowledgeBase(knowledgeBaseId, [page.id]),
      );

    await file(spaceId);
    await expect(agentReads(page.id)).resolves.toMatchObject({ content: 'Brief' });

    await expect(file(mine.id)).rejects.toThrow(AGENT_SPACE_DOCUMENT_CANNOT_LEAVE);
    await expect(
      assertDocumentsMayLeaveLibrary(ctx, { ids: [page.id], knowledgeBaseId: spaceId }),
    ).rejects.toThrow(AGENT_SPACE_DOCUMENT_CANNOT_LEAVE);
    await expect(
      assertDocumentsMayLeaveLibrary(ctx, { ids: [page.id], knowledgeBaseId: mine.id }),
    ).resolves.toBeUndefined();
  });
});
