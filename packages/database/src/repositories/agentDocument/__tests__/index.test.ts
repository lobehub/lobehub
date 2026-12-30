// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { PolicyLoad } from '../../../models/agentDocuments/types';
import {
  agentDocuments,
  agents,
  documents,
  knowledgeBases,
  SKILL_MANAGEMENT_SOURCE,
  SKILL_MANAGEMENT_SOURCE_TYPE,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentSpaceRepository } from '../../agentSpace';
import { AgentDocumentRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-document-repository-user';
const agentId = 'agent-document-repository-agent';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, title: 'Agent', userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentDocumentRepository', () => {
  it('creates the document row and its binding together', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);

    const created = await repo.create(agentId, 'notes.md', '# Notes');

    const [binding] = await serverDB
      .select()
      .from(agentDocuments)
      .where(eq(agentDocuments.id, created.id));
    const [document] = await serverDB
      .select()
      .from(documents)
      .where(eq(documents.id, created.documentId));

    expect(binding?.documentId).toBe(document?.id);
    expect(document?.content).toBe('# Notes');
  });

  it('files ordinary documents into the agent’s space, created once on first write', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);

    const first = await repo.create(agentId, 'plan.md', '# Plan');
    const second = await repo.create(agentId, 'notes.md', '# Notes');

    const spaceId = await new AgentSpaceRepository(serverDB, userId).findId(agentId);
    expect(spaceId).toBeDefined();
    const rows = await serverDB
      .select({ id: documents.id, knowledgeBaseId: documents.knowledgeBaseId })
      .from(documents)
      .where(eq(documents.userId, userId));
    expect(rows.map((row) => row.knowledgeBaseId)).toEqual([spaceId, spaceId]);
    expect(rows.map((row) => row.id).sort()).toEqual([first.documentId, second.documentId].sort());
    await expect(
      serverDB.select().from(knowledgeBases).where(eq(knowledgeBases.userId, userId)),
    ).resolves.toHaveLength(1);
  });

  it('keeps skill files and custom-source documents out of the space', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);

    const skill = await repo.create(agentId, 'SKILL.md', '# Skill', {
      source: SKILL_MANAGEMENT_SOURCE,
      sourceType: SKILL_MANAGEMENT_SOURCE_TYPE,
    });
    const custom = await repo.create(agentId, 'criterion.md', 'check', {
      source: 'verify://criterion',
    });

    for (const { documentId } of [skill, custom]) {
      const [row] = await serverDB
        .select({ knowledgeBaseId: documents.knowledgeBaseId })
        .from(documents)
        .where(eq(documents.id, documentId));
      expect(row.knowledgeBaseId).toBeNull();
    }
    await expect(new AgentSpaceRepository(serverDB, userId).findId(agentId)).resolves.toBe(
      undefined,
    );
  });

  it('takes a document out of the space when it becomes a skill index', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);
    const skill = {
      source: SKILL_MANAGEMENT_SOURCE,
      sourceType: SKILL_MANAGEMENT_SOURCE_TYPE,
    } as const;
    const [library] = await serverDB
      .insert(knowledgeBases)
      .values({ name: 'Library', userId })
      .returning();
    const inSpace = await repo.create(agentId, 'space-note.md', '# Note');
    const inLibrary = await repo.create(agentId, 'library-note.md', '# Note');
    await serverDB
      .update(documents)
      .set({ knowledgeBaseId: library.id })
      .where(eq(documents.id, inLibrary.documentId));

    for (const source of [inSpace, inLibrary]) {
      const bundle = await repo.create(agentId, `${source.filename}-bundle`, '', {
        fileType: 'skills/bundle',
        ...skill,
      });
      await repo.convertToSkillIndex({
        ...skill,
        agentDocumentId: source.id,
        content: '# Skill',
        filename: source.filename,
        metadata: {},
        parentId: bundle.documentId,
        title: source.filename,
      });
    }

    const knowledgeBaseIdOf = async (id: string) => {
      const [row] = await serverDB
        .select({ knowledgeBaseId: documents.knowledgeBaseId })
        .from(documents)
        .where(eq(documents.id, id));
      return row.knowledgeBaseId;
    };
    await expect(knowledgeBaseIdOf(inSpace.documentId)).resolves.toBeNull();
    await expect(knowledgeBaseIdOf(inLibrary.documentId)).resolves.toBe(library.id);
  });

  it('rolls back the document row when the binding insert fails', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);

    await expect(repo.create('missing-agent', 'orphan.md', 'orphan')).rejects.toThrow();

    const orphans = await serverDB
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.filename, 'orphan.md'));
    expect(orphans).toEqual([]);
  });

  it('updates the backing document and binding policy in one call', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);
    const created = await repo.create(agentId, 'rules.md', 'old');

    await repo.update(created.id, { content: 'new', policyLoad: PolicyLoad.DISABLED });

    const [row] = await serverDB
      .select({ content: documents.content, policyLoad: agentDocuments.policyLoad })
      .from(agentDocuments)
      .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
      .where(eq(agentDocuments.id, created.id));
    expect(row).toEqual({ content: 'new', policyLoad: 'disabled' });
  });

  it('converts a binding into a skill index while keeping both ids', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);
    const bundle = await repo.create(agentId, 'my-skill', '');
    const doc = await repo.create(agentId, 'draft.md', 'draft');

    const converted = await repo.convertToSkillIndex({
      agentDocumentId: doc.id,
      content: 'skill body',
      filename: 'SKILL.md',
      metadata: {},
      parentId: bundle.documentId,
      source: 'agent-skill://my-skill/SKILL.md',
      sourceType: 'agent',
      title: 'My Skill',
    });

    expect(converted).toMatchObject({
      documentId: doc.documentId,
      fileType: 'skills/index',
      filename: 'SKILL.md',
      id: doc.id,
      templateId: 'agent-skill',
    });
  });

  it('permanently deletes a subtree and returns no files for file-less documents', async () => {
    const repo = new AgentDocumentRepository(serverDB, userId);
    const folder = await repo.create(agentId, 'folder', '');
    const child = await repo.create(agentId, 'child.md', 'child', {
      parentId: folder.documentId,
    });

    expect(await repo.permanentlyDeleteSubtree(agentId, folder.documentId)).toEqual([]);

    const remaining = await serverDB
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.id, child.documentId));
    expect(remaining).toEqual([]);
  });
});
