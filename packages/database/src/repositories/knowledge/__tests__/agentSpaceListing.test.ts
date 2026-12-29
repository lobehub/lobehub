// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, documents, knowledgeBases, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentSpaceRepository } from '../../agentSpace';
import { KnowledgeRepo } from '../index';

const db: LobeChatDatabase = await getTestDB();

const userId = 'agent-space-listing-user';
const agentId = 'agt_space_listing';
const repo = new KnowledgeRepo(db, userId);

const insertDocument = async (
  id: string,
  overrides: Partial<typeof documents.$inferInsert> = {},
  binding: Partial<typeof agentDocuments.$inferInsert> = {},
) => {
  await db.insert(documents).values({
    fileType: 'custom/document',
    id,
    source: `agent-document://${agentId}/${id}.md`,
    sourceType: 'agent',
    title: id,
    totalCharCount: 0,
    totalLineCount: 0,
    userId,
    ...overrides,
  });
  await db.insert(agentDocuments).values({ agentId, documentId: id, userId, ...binding });
};

const listedIn = async (knowledgeBaseId: string) =>
  (await repo.query({ knowledgeBaseId })).map(({ id }) => id).sort();

let spaceId: string;

beforeEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId]));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, title: 'Writer', userId });
  spaceId = (await new AgentSpaceRepository(db, userId).ensure(agentId))!;
});

describe("KnowledgeRepo.query in an agent's space", () => {
  it('hides documents the agent deleted until they are restored', async () => {
    await insertDocument('doc-live', { knowledgeBaseId: spaceId });
    await insertDocument('doc-gone', { knowledgeBaseId: spaceId }, { deletedAt: new Date() });

    await expect(listedIn(spaceId)).resolves.toEqual(['doc-live']);

    await db
      .update(agentDocuments)
      .set({ deletedAt: null })
      .where(eq(agentDocuments.documentId, 'doc-gone'));
    await expect(listedIn(spaceId)).resolves.toEqual(['doc-gone', 'doc-live']);
  });

  it('hides what an Agent Share visitor produced', async () => {
    await insertDocument('doc-visitor', {
      knowledgeBaseId: spaceId,
      metadata: { agentShare: { shareId: 'share', visitorUserId: 'visitor' } },
    });

    await expect(listedIn(spaceId)).resolves.toEqual([]);
  });

  it('keeps a deleted agent document in a library the user filed it into', async () => {
    await db.insert(knowledgeBases).values({ id: 'kb-own', name: 'Own', userId });
    await insertDocument('doc-filed', { knowledgeBaseId: 'kb-own' }, { deletedAt: new Date() });

    await expect(listedIn('kb-own')).resolves.toEqual(['doc-filed']);
  });
});
