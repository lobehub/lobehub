// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentDocuments,
  agents,
  documents,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { AgentDocumentsService } from '@/server/services/agentDocuments';

import { agentDocumentRouter } from '../../agentDocument';
import { cleanupTestUser, createTestUser } from './setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

// The services wired by the procedure construct a FileService; avoid S3 initialization.
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

const context = (userId: string, workspaceId?: string) => ({
  jwtPayload: { userId },
  userId,
  workspaceId,
});

const caller = (userId: string, workspaceId?: string) =>
  agentDocumentRouter.createCaller(context(userId, workspaceId));

describe('agentDocument.associateDocument', () => {
  let db: LobeChatDatabase;
  let ownerId: string;
  let memberId: string;
  let workspaceId: string | undefined;

  const createAgent = async (
    userId: string,
    values: Partial<typeof agents.$inferInsert> = {},
  ): Promise<string> => {
    const [agent] = await db
      .insert(agents)
      .values({ userId, ...values })
      .returning({ id: agents.id });
    return agent.id;
  };

  const createDocument = async (userId: string, scopeWorkspaceId?: string): Promise<string> => {
    const [document] = await db
      .insert(documents)
      .values({
        content: 'Crawled page',
        fileType: 'custom/document',
        source: `https://example.com/${userId}/${Math.random()}`,
        sourceType: 'web',
        title: 'Crawled page',
        totalCharCount: 12,
        totalLineCount: 1,
        userId,
        workspaceId: scopeWorkspaceId,
      })
      .returning({ id: documents.id });
    return document.id;
  };

  const bindingsOf = (documentId: string) =>
    db.select().from(agentDocuments).where(eq(agentDocuments.documentId, documentId));

  beforeEach(async () => {
    db = await getTestDB();
    testDB = db;
    [ownerId, memberId] = await Promise.all([createTestUser(db), createTestUser(db)]);
    workspaceId = undefined;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await Promise.all([ownerId, memberId].map((id) => cleanupTestUser(db, id)));
  });

  describe('personal scope', () => {
    it('binds the document to the caller’s own agent', async () => {
      const agentId = await createAgent(ownerId);
      const documentId = await createDocument(ownerId);

      const result = await caller(ownerId).associateDocument({ agentId, documentId });

      expect(result.id).toBeTruthy();
      await expect(bindingsOf(documentId)).resolves.toMatchObject([
        { agentId, documentId, id: result.id, userId: ownerId },
      ]);
    });

    it('returns NOT_FOUND for an agent that does not exist instead of a foreign-key 500', async () => {
      const documentId = await createDocument(ownerId);

      await expect(
        caller(ownerId).associateDocument({ agentId: 'agt_missing', documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('returns NOT_FOUND for an agent that was deleted for good', async () => {
      const agentId = await createAgent(ownerId);
      const documentId = await createDocument(ownerId);
      await db.delete(agents).where(eq(agents.id, agentId));

      await expect(
        caller(ownerId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('returns NOT_FOUND for an agent sitting in the recycle bin', async () => {
      const agentId = await createAgent(ownerId);
      const documentId = await createDocument(ownerId);
      await new AgentModel(db, ownerId).softDelete([agentId], { deletedAt: new Date() });

      await expect(
        caller(ownerId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('returns NOT_FOUND for another user’s agent', async () => {
      const agentId = await createAgent(ownerId);
      const documentId = await createDocument(memberId);

      await expect(
        caller(memberId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('maps an agent purged after the check to NOT_FOUND', async () => {
      const agentId = await createAgent(ownerId);
      const documentId = await createDocument(ownerId);
      // The agent disappears between the access check and the insert.
      const associate = AgentDocumentsService.prototype.associateDocument;
      vi.spyOn(AgentDocumentsService.prototype, 'associateDocument').mockImplementation(
        async function (this: AgentDocumentsService, ...args) {
          await db.delete(agents).where(eq(agents.id, agentId));
          return associate.apply(this, args);
        },
      );

      await expect(
        caller(ownerId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });
  });

  describe('workspace scope', () => {
    beforeEach(async () => {
      const [workspace] = await db
        .insert(workspaces)
        .values({ name: 'Agent documents', primaryOwnerId: ownerId, slug: `ad-${ownerId}` })
        .returning();
      workspaceId = workspace.id;
      await db.insert(workspaceMembers).values([
        { role: 'owner', userId: ownerId, workspaceId },
        { role: 'member', userId: memberId, workspaceId },
      ]);
    });

    it('lets a member bind to a public workspace agent they can use', async () => {
      const agentId = await createAgent(ownerId, { visibility: 'public', workspaceId });
      const documentId = await createDocument(memberId, workspaceId);

      const result = await caller(memberId, workspaceId).associateDocument({
        agentId,
        documentId,
      });

      expect(result.id).toBeTruthy();
      await expect(bindingsOf(documentId)).resolves.toMatchObject([
        { agentId, documentId, workspaceId },
      ]);
    });

    it('returns FORBIDDEN for another member’s private agent', async () => {
      const agentId = await createAgent(ownerId, { visibility: 'private', workspaceId });
      const documentId = await createDocument(memberId, workspaceId);

      await expect(
        caller(memberId, workspaceId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('returns NOT_FOUND for an agent that does not exist', async () => {
      const documentId = await createDocument(memberId, workspaceId);

      await expect(
        caller(memberId, workspaceId).associateDocument({ agentId: 'agt_missing', documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });

    it('returns NOT_FOUND for an agent outside the active workspace', async () => {
      // A personal agent id carried over after switching into the workspace.
      const agentId = await createAgent(memberId);
      const documentId = await createDocument(memberId, workspaceId);

      await expect(
        caller(memberId, workspaceId).associateDocument({ agentId, documentId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(bindingsOf(documentId)).resolves.toEqual([]);
    });
  });
});
