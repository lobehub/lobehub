// @vitest-environment node
import { agents, documents, knowledgeBases, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { AgentSpaceRepository } from '@/database/repositories/agentSpace';
import type { LobeChatDatabase } from '@/database/type';

import { DocumentService } from '../document';
import {
  AGENT_SPACE_DOCUMENT_CANNOT_LEAVE,
  assertDocumentsMayLeaveLibrary,
  fileIntoLibrary,
} from './index';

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
