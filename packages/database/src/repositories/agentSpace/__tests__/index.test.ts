// @vitest-environment node
import { DEFAULT_INBOX_AVATAR, DEFAULT_INBOX_TITLE } from '@lobechat/const';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { KnowledgeBaseModel } from '../../../models/knowledgeBase';
import {
  AGENT_SKILL_TEMPLATE_ID,
  agentDocuments,
  agents,
  agentsKnowledgeBases,
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  SKILL_MANAGEMENT_SOURCE,
  SKILL_MANAGEMENT_SOURCE_TYPE,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentSpaceRepository } from '../index';

const db: LobeChatDatabase = await getTestDB();

const userId = 'agent-space-user';
const otherUserId = 'agent-space-other-user';
const agentId = 'agt_space_1';
const repository = new AgentSpaceRepository(db, userId);
const isServerDB = process.env.TEST_SERVER_DB === '1';
const editedAt = new Date('2024-01-02T03:04:05.000Z');

const insertDocument = async (
  id: string,
  overrides: Partial<typeof documents.$inferInsert> = {},
  binding: Partial<typeof agentDocuments.$inferInsert> | null = {},
) => {
  await db.insert(documents).values({
    fileType: 'custom/document',
    id,
    source: `agent-document://${agentId}/${id}.md`,
    sourceType: 'agent',
    title: id,
    totalCharCount: 0,
    totalLineCount: 0,
    updatedAt: editedAt,
    userId,
    ...overrides,
  });
  if (binding)
    await db.insert(agentDocuments).values({ agentId, documentId: id, userId, ...binding });
};

const knowledgeBaseIdOf = async (id: string) => {
  const [row] = await db
    .select({ knowledgeBaseId: documents.knowledgeBaseId })
    .from(documents)
    .where(eq(documents.id, id));
  return row.knowledgeBaseId;
};

beforeEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId, otherUserId]));
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(agents).values({ id: agentId, title: 'Writer', userId });
});

describe('AgentSpaceRepository', () => {
  describe('ensure', () => {
    it('creates one hidden, disabled space per agent even under concurrent calls', async () => {
      const ids = await Promise.all([
        repository.ensure(agentId),
        repository.ensure(agentId),
        repository.ensure(agentId),
      ]);

      expect(new Set(ids).size).toBe(1);
      const spaces = await db
        .select()
        .from(knowledgeBases)
        .where(eq(knowledgeBases.userId, userId));
      expect(spaces).toHaveLength(1);
      expect(spaces[0]).toMatchObject({
        name: 'Writer',
        settings: { owner: { id: agentId, type: 'agent' } },
        type: 'agent',
      });
      await expect(
        db.select().from(agentsKnowledgeBases).where(eq(agentsKnowledgeBases.agentId, agentId)),
      ).resolves.toMatchObject([{ enabled: false, knowledgeBaseId: ids[0] }]);
      await expect(new KnowledgeBaseModel(db, userId).query()).resolves.toEqual([]);
    });

    it('does not create a space for an agent the caller cannot see', async () => {
      await expect(
        new AgentSpaceRepository(db, otherUserId).ensure(agentId),
      ).resolves.toBeUndefined();
      await expect(
        db.select().from(knowledgeBases).where(eq(knowledgeBases.userId, userId)),
      ).resolves.toEqual([]);
    });

    it('does not reveal an existing space to a caller who cannot see the agent', async () => {
      await repository.ensure(agentId);
      const outsider = new AgentSpaceRepository(db, otherUserId);

      await expect(outsider.findId(agentId)).resolves.toBeUndefined();
      await expect(outsider.ensure(agentId)).resolves.toBeUndefined();
    });

    it('does not mistake an ordinary mounted library for the space', async () => {
      await db.insert(knowledgeBases).values({ id: 'kb-mounted', name: 'Mounted', userId });
      await db
        .insert(agentsKnowledgeBases)
        .values({ agentId, knowledgeBaseId: 'kb-mounted', userId });

      await expect(repository.findId(agentId)).resolves.toBeUndefined();
    });
  });

  describe('list', () => {
    it('returns only the spaces of agents the caller can see, with agent identity', async () => {
      const spaceId = await repository.ensure(agentId);
      await db.insert(knowledgeBases).values({ id: 'kb-plain', name: 'Plain', userId });
      await db
        .insert(agentsKnowledgeBases)
        .values({ agentId, knowledgeBaseId: 'kb-plain', userId });

      await expect(repository.list()).resolves.toMatchObject([
        { agentId, id: spaceId, title: 'Writer' },
      ]);
      await expect(new AgentSpaceRepository(db, otherUserId).list()).resolves.toEqual([]);
    });

    it('lists an agent whose documents have not been moved into a space yet', async () => {
      await insertDocument('doc-waiting');

      await expect(repository.list()).resolves.toMatchObject([
        { agentId, id: null, itemCount: 1, pending: true, updatedAt: editedAt },
      ]);

      await repository.migrateBatch(agentId);
      await expect(repository.list()).resolves.toMatchObject([
        { agentId, id: expect.any(String), itemCount: 1, pending: false, updatedAt: editedAt },
      ]);
    });

    it('counts only what the library shows, before and after the migration', async () => {
      await insertDocument('doc-live');
      await insertDocument('doc-deleted', {}, { deletedAt: new Date() });
      await insertDocument('doc-visitor', { metadata: { agentShare: { shareId: 's' } } });
      await insertDocument('doc-folder', { fileType: 'custom/folder' });
      await insertDocument('doc-archive', {
        fileType: 'custom/folder',
        filename: '.tool-results',
      });
      await insertDocument('doc-archived', { parentId: 'doc-archive' });
      await insertDocument('doc-skill', {
        source: SKILL_MANAGEMENT_SOURCE,
        sourceType: SKILL_MANAGEMENT_SOURCE_TYPE,
      });

      await expect(repository.list()).resolves.toMatchObject([{ itemCount: 1, pending: true }]);
      await repository.migrateBatch(agentId);
      await expect(repository.list()).resolves.toMatchObject([{ itemCount: 1, pending: false }]);
    });

    it('counts pages and files added to the library by hand', async () => {
      const spaceId = await repository.ensure(agentId);
      await insertDocument(
        'doc-by-hand',
        { knowledgeBaseId: spaceId, source: 'page', sourceType: 'api' },
        null,
      );
      await db.insert(files).values({
        fileType: 'application/pdf',
        id: 'file-by-hand',
        name: 'a.pdf',
        size: 1,
        url: 'a.pdf',
        userId,
      });
      await db
        .insert(knowledgeBaseFiles)
        .values({ fileId: 'file-by-hand', knowledgeBaseId: spaceId!, userId });

      await expect(repository.list()).resolves.toMatchObject([{ itemCount: 2, pending: false }]);
    });

    it('previews the three newest titles across the library and documents still waiting', async () => {
      const day = (date: number) => new Date(Date.UTC(2024, 0, date));
      await insertDocument('doc-1', { title: 'Oldest', updatedAt: day(1) });
      await insertDocument('doc-3', { title: 'Third', updatedAt: day(3) });
      await repository.migrateBatch(agentId);
      await insertDocument('doc-4', { title: 'Newest', updatedAt: day(4) });
      // No title of its own: shown by its file name, as in the library.
      await insertDocument('doc-2', { filename: 'second.md', title: ' ', updatedAt: day(2) });
      await insertDocument('doc-5', { title: 'Deleted', updatedAt: day(5) }, { deletedAt: day(5) });

      const [space] = await repository.list();
      expect(space.recentItems.map(({ title }) => title)).toEqual(['Newest', 'Third', 'second.md']);
    });

    it('reads excerpt sources only for documents the caller can see', async () => {
      await insertDocument('doc-body', { content: 'x'.repeat(5000), title: 'Body' });

      const [source] = await repository.readExcerptSources(['doc-body', 'missing']);
      expect(source).toMatchObject({ id: 'doc-body', title: 'Body' });
      expect(source.content).toHaveLength(1024);
      await expect(
        new AgentSpaceRepository(db, otherUserId).readExcerptSources(['doc-body']),
      ).resolves.toEqual([]);
    });

    it('includes the inbox under its default identity, and no other built-in agent', async () => {
      await db.insert(agents).values([
        { id: 'agt_inbox', slug: 'inbox', userId, virtual: true },
        { id: 'agt_builtin', slug: 'page-agent', userId, virtual: true },
      ]);
      for (const id of ['agt_inbox', 'agt_builtin'])
        await insertDocument(
          `doc-${id}`,
          { source: `agent-document://${id}/a.md` },
          { agentId: id },
        );

      await expect(repository.list()).resolves.toMatchObject([
        { agentId: 'agt_inbox', avatar: DEFAULT_INBOX_AVATAR, title: DEFAULT_INBOX_TITLE },
      ]);
    });

    it('hides agents without documents, and trashed agents', async () => {
      await expect(repository.list()).resolves.toEqual([]);

      await insertDocument('doc-of-trashed');
      await db.update(agents).set({ isDeleted: true }).where(eq(agents.id, agentId));
      await expect(repository.list()).resolves.toEqual([]);
    });
  });

  describe('findOwner', () => {
    it('follows a rename and stays hidden from others', async () => {
      await repository.ensure(agentId);
      await db.update(agents).set({ title: 'Editor' }).where(eq(agents.id, agentId));

      await expect(repository.findOwner(agentId)).resolves.toMatchObject({
        agentId,
        title: 'Editor',
      });
      await expect(
        new AgentSpaceRepository(db, otherUserId).findOwner(agentId),
      ).resolves.toBeUndefined();
    });
  });

  describe('list in a workspace', () => {
    it('hides a public agent whose space is still private to its creator', async () => {
      const workspaceId = 'ws-agent-space';
      await db.insert(workspaces).values({
        id: workspaceId,
        name: 'Team',
        primaryOwnerId: userId,
        slug: 'agent-space-team',
      });
      await db.insert(agents).values({
        id: 'agt_space_ws',
        title: 'Team agent',
        userId,
        visibility: 'public',
        workspaceId,
      });
      await db.insert(knowledgeBases).values({
        id: 'kb-private-space',
        name: 'Team agent',
        settings: { owner: { id: 'agt_space_ws', type: 'agent' } },
        type: 'agent',
        userId,
        visibility: 'private',
        workspaceId,
      });
      await db.insert(agentsKnowledgeBases).values({
        agentId: 'agt_space_ws',
        enabled: false,
        knowledgeBaseId: 'kb-private-space',
        userId,
        workspaceId,
      });

      await expect(new AgentSpaceRepository(db, userId, workspaceId).list()).resolves.toHaveLength(
        1,
      );
      await expect(new AgentSpaceRepository(db, otherUserId, workspaceId).list()).resolves.toEqual(
        [],
      );
    });
  });

  describe('migrateBatch', () => {
    it('moves dedicated documents, including soft-deleted bindings, and keeps updatedAt', async () => {
      await insertDocument('doc-a');
      await insertDocument('doc-trashed', {}, { deletedAt: new Date() });

      const result = await repository.migrateBatch(agentId);

      const spaceId = await repository.findId(agentId);
      expect(spaceId).toBeDefined();
      expect(result).toEqual({ done: true, ejected: 0, migrated: 2, skipped: false });
      await expect(knowledgeBaseIdOf('doc-a')).resolves.toBe(spaceId);
      await expect(knowledgeBaseIdOf('doc-trashed')).resolves.toBe(spaceId);
      const [row] = await db.select().from(documents).where(eq(documents.id, 'doc-a'));
      expect(row.updatedAt).toEqual(editedAt);
    });

    it('leaves managed skills out of the space, even ones this agent owns', async () => {
      const skill = {
        source: SKILL_MANAGEMENT_SOURCE,
        sourceType: SKILL_MANAGEMENT_SOURCE_TYPE,
      } as const;
      await insertDocument('skill-owned', skill, { templateId: AGENT_SKILL_TEMPLATE_ID });
      await insertDocument('skill-borrowed', skill);

      await expect(repository.migrateBatch(agentId)).resolves.toMatchObject({ migrated: 0 });

      await expect(knowledgeBaseIdOf('skill-owned')).resolves.toBeNull();
      await expect(knowledgeBaseIdOf('skill-borrowed')).resolves.toBeNull();
      await expect(repository.findId(agentId)).resolves.toBeUndefined();
    });

    it('leaves associated documents and documents already in a library untouched', async () => {
      await db.insert(knowledgeBases).values({ id: 'kb-home', name: 'Home', userId });
      await insertDocument('doc-page', { source: 'page', sourceType: 'api' });
      await insertDocument('doc-other-agent', { source: 'agent-document://agt_space_2/x.md' });
      // `_` must match literally: this source would pass a LIKE prefix for agt_space_1.
      await insertDocument('doc-like-wildcard', { source: 'agent-document://agtXspace_1/x.md' });
      await insertDocument('doc-in-library', { knowledgeBaseId: 'kb-home' });

      await expect(repository.migrateBatch(agentId)).resolves.toEqual({
        done: true,
        ejected: 0,
        migrated: 0,
        skipped: false,
      });

      await expect(knowledgeBaseIdOf('doc-page')).resolves.toBeNull();
      await expect(knowledgeBaseIdOf('doc-other-agent')).resolves.toBeNull();
      await expect(knowledgeBaseIdOf('doc-like-wildcard')).resolves.toBeNull();
      await expect(knowledgeBaseIdOf('doc-in-library')).resolves.toBe('kb-home');
      await expect(repository.findId(agentId)).resolves.toBeUndefined();
    });

    it('resumes across batches, stays correct half-migrated, and is idempotent', async () => {
      for (const id of ['doc-1', 'doc-2', 'doc-3']) await insertDocument(id);

      await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
        done: false,
        ejected: 0,
        migrated: 2,
        skipped: false,
      });
      await expect(knowledgeBaseIdOf('doc-3')).resolves.toBeNull();
      await expect(
        db.select().from(agentDocuments).where(eq(agentDocuments.agentId, agentId)),
      ).resolves.toHaveLength(3);

      await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
        done: true,
        ejected: 0,
        migrated: 1,
        skipped: false,
      });
      await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
        done: true,
        ejected: 0,
        migrated: 0,
        skipped: false,
      });
      await expect(
        db.select().from(knowledgeBases).where(eq(knowledgeBases.userId, userId)),
      ).resolves.toHaveLength(1);
    });

    it('picks up a document written after the agent finished migrating', async () => {
      await insertDocument('doc-first');
      await repository.migrateBatch(agentId);

      await insertDocument('doc-straggler');
      await repository.migrateBatch(agentId);

      await expect(knowledgeBaseIdOf('doc-straggler')).resolves.toBe(
        await repository.findId(agentId),
      );
    });

    describe('skill files an earlier migration filed into the space', () => {
      const skill = {
        source: SKILL_MANAGEMENT_SOURCE,
        sourceType: SKILL_MANAGEMENT_SOURCE_TYPE,
      } as const;
      const owned = { templateId: AGENT_SKILL_TEMPLATE_ID };

      it('takes them back out and keeps the ordinary documents in', async () => {
        await insertDocument('doc-ordinary');
        await repository.migrateBatch(agentId);
        const spaceId = (await repository.findId(agentId))!;
        await insertDocument('skill-bundle', { ...skill, knowledgeBaseId: spaceId }, owned);
        await insertDocument('skill-index', { ...skill, knowledgeBaseId: spaceId }, owned);

        await expect(repository.migrateBatch(agentId)).resolves.toEqual({
          done: true,
          ejected: 2,
          migrated: 0,
          skipped: false,
        });

        await expect(knowledgeBaseIdOf('skill-bundle')).resolves.toBeNull();
        await expect(knowledgeBaseIdOf('skill-index')).resolves.toBeNull();
        await expect(knowledgeBaseIdOf('doc-ordinary')).resolves.toBe(spaceId);
        const [row] = await db.select().from(documents).where(eq(documents.id, 'skill-index'));
        expect(row.updatedAt).toEqual(editedAt);
        // A repeat finds nothing left in either direction.
        await expect(repository.migrateBatch(agentId)).resolves.toEqual({
          done: true,
          ejected: 0,
          migrated: 0,
          skipped: false,
        });
      });

      it('leaves skill files in a user library, and files that are not its own skills', async () => {
        await insertDocument('doc-ordinary');
        await repository.migrateBatch(agentId);
        const spaceId = (await repository.findId(agentId))!;
        await db.insert(knowledgeBases).values({ id: 'kb-user', name: 'Mine', userId });
        await insertDocument('skill-in-library', { ...skill, knowledgeBaseId: 'kb-user' }, owned);
        // Borrowed: no skill template on the binding, so it is not this agent's skill.
        await insertDocument('skill-borrowed', { ...skill, knowledgeBaseId: spaceId });
        await insertDocument('doc-page', {
          knowledgeBaseId: spaceId,
          source: 'page',
          sourceType: 'api',
        });

        await expect(repository.migrateBatch(agentId)).resolves.toMatchObject({ ejected: 0 });

        await expect(knowledgeBaseIdOf('skill-in-library')).resolves.toBe('kb-user');
        await expect(knowledgeBaseIdOf('skill-borrowed')).resolves.toBe(spaceId);
        await expect(knowledgeBaseIdOf('doc-page')).resolves.toBe(spaceId);
      });

      it('resumes across batches until every misfiled skill file is out', async () => {
        await insertDocument('doc-ordinary');
        await repository.migrateBatch(agentId);
        const spaceId = (await repository.findId(agentId))!;
        for (const id of ['skill-1', 'skill-2', 'skill-3'])
          await insertDocument(id, { ...skill, knowledgeBaseId: spaceId }, owned);

        await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
          done: false,
          ejected: 2,
          migrated: 0,
          skipped: false,
        });
        await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
          done: true,
          ejected: 1,
          migrated: 0,
          skipped: false,
        });
      });
    });

    // Try-lock needs a second session to observe the holder, which PGlite cannot provide.
    it.skipIf(!isServerDB)(
      'skips instead of waiting when another batch holds the agent',
      async () => {
        await insertDocument('doc-held');

        await db.transaction(async (holder) => {
          await holder.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`agentSpaceMigration:${agentId}`})::bigint)`,
          );

          await expect(repository.migrateBatch(agentId)).resolves.toEqual({
            done: false,
            ejected: 0,
            migrated: 0,
            skipped: true,
          });
        });
      },
    );
  });
});
