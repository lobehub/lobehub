// @vitest-environment node
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { AgentSpaceRepository } from '../../repositories/agentSpace';
import {
  agentDocuments,
  agentHistoryJobs,
  agentsKnowledgeBases,
  documents,
  knowledgeBases,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'space-owner';
const recipientId = 'space-recipient';
const wsId = 'space-ws';

const insertAgentDocument = async (
  agentId: string,
  id: string,
  scope: { userId: string; workspaceId?: string | null },
) => {
  await serverDB.insert(documents).values({
    fileType: 'custom/document',
    id,
    source: `agent-document://${agentId}/${id}.md`,
    sourceType: 'agent',
    title: id,
    totalCharCount: 0,
    totalLineCount: 0,
    ...scope,
  });
  await serverDB.insert(agentDocuments).values({ agentId, documentId: id, ...scope });
};

const documentRow = async (id: string) => {
  const [row] = await serverDB
    .select({
      knowledgeBaseId: documents.knowledgeBaseId,
      userId: documents.userId,
      workspaceId: documents.workspaceId,
    })
    .from(documents)
    .where(eq(documents.id, id));
  return row;
};

const spacesOf = (agentId: string) =>
  serverDB
    .select()
    .from(knowledgeBases)
    .where(
      and(
        eq(knowledgeBases.type, 'agent'),
        sql`${knowledgeBases.settings} -> 'owner' ->> 'id' = ${agentId}`,
      ),
    );

beforeEach(async () => {
  await serverDB.delete(agentHistoryJobs);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: ownerId }, { id: recipientId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: wsId, name: 'Space WS', primaryOwnerId: ownerId, slug: 'space-ws' });
});

afterEach(async () => {
  await serverDB.delete(agentHistoryJobs);
  await serverDB.delete(users);
});

describe('agent knowledge space ownership', () => {
  it('hands a PRIVATE agent’s space over with the agent instead of detaching it', async () => {
    const agent = await new AgentModel(serverDB, ownerId, wsId).create({
      slug: 'space-handover',
      title: 'Writer',
      visibility: 'private',
    });
    await insertAgentDocument(agent.id, 'doc-handover', { userId: ownerId, workspaceId: wsId });
    await new AgentSpaceRepository(serverDB, ownerId, wsId).migrateBatch(agent.id);
    const [space] = await spacesOf(agent.id);

    await serverDB.transaction((trx) =>
      new AgentModel(serverDB, recipientId, wsId).transferAgentOwnership(trx, {
        agentId: agent.id,
        fromUserId: ownerId,
        toUserId: recipientId,
      }),
    );

    await expect(spacesOf(agent.id)).resolves.toMatchObject([
      { id: space.id, userId: recipientId, workspaceId: wsId },
    ]);
    await expect(
      new AgentSpaceRepository(serverDB, recipientId, wsId).findId(agent.id),
    ).resolves.toBe(space.id);
    await expect(documentRow('doc-handover')).resolves.toMatchObject({
      knowledgeBaseId: space.id,
      userId: recipientId,
    });
  });

  it('moves the space across scopes and drops the documents that stayed behind', async () => {
    const model = new AgentModel(serverDB, ownerId);
    const agent = await model.create({ slug: 'space-move', title: 'Writer' });
    const borrower = await model.create({ slug: 'space-borrower', title: 'Borrower' });
    await insertAgentDocument(agent.id, 'doc-moves', { userId: ownerId });
    await insertAgentDocument(agent.id, 'doc-stays', { userId: ownerId });
    // Another agent outside the transfer reads it, so it stays in the source scope.
    await serverDB
      .insert(agentDocuments)
      .values({ agentId: borrower.id, documentId: 'doc-stays', userId: ownerId });
    await new AgentSpaceRepository(serverDB, ownerId).migrateBatch(agent.id);
    const [space] = await spacesOf(agent.id);

    await model.transferAgent(agent.id, wsId, ownerId, 'private');

    await expect(spacesOf(agent.id)).resolves.toMatchObject([
      { id: space.id, userId: ownerId, visibility: 'private', workspaceId: wsId },
    ]);
    await expect(documentRow('doc-moves')).resolves.toMatchObject({
      knowledgeBaseId: space.id,
      workspaceId: wsId,
    });
    await expect(documentRow('doc-stays')).resolves.toMatchObject({
      knowledgeBaseId: null,
      workspaceId: null,
    });
    await expect(new AgentSpaceRepository(serverDB, ownerId, wsId).list()).resolves.toMatchObject([
      { agentId: agent.id, id: space.id },
    ]);
  });

  it('hides a trashed agent’s space and deletes it on purge', async () => {
    const model = new AgentModel(serverDB, ownerId);
    const agent = await model.create({ slug: 'space-purge', title: 'Writer' });
    await insertAgentDocument(agent.id, 'doc-purge', { userId: ownerId });
    const repository = new AgentSpaceRepository(serverDB, ownerId);
    await repository.migrateBatch(agent.id);

    await model.softDelete([agent.id], { deletedAt: new Date() });
    await expect(repository.list()).resolves.toEqual([]);
    await expect(spacesOf(agent.id)).resolves.toHaveLength(1);

    await expect(model.purge([agent.id])).resolves.toEqual([agent.id]);
    await expect(spacesOf(agent.id)).resolves.toEqual([]);
    await expect(
      serverDB
        .select()
        .from(agentsKnowledgeBases)
        .where(eq(agentsKnowledgeBases.agentId, agent.id)),
    ).resolves.toEqual([]);
    // The document row itself is not the purge's business; it only leaves the space.
    await expect(documentRow('doc-purge')).resolves.toMatchObject({ knowledgeBaseId: null });
  });
});
