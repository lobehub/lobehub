// @vitest-environment node
import { DEFAULT_INBOX_AVATAR, DEFAULT_INBOX_TITLE } from '@lobechat/const';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { AgentDocumentModel } from '../../../models/agentDocuments';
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
import { KnowledgeRepo } from '../../knowledge';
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

  describe('documents people put in the library', () => {
    const bindingsOf = (documentId: string) =>
      db.select().from(agentDocuments).where(eq(agentDocuments.documentId, documentId));

    /** A page created from the library page: its own row plus the file row mirroring it. */
    const insertLibraryPage = async (id: string, spaceId: string) => {
      await db.insert(files).values({
        fileType: 'custom/document',
        id: `file_${id}`,
        name: id,
        size: 1,
        url: 'internal://document/placeholder',
        userId,
      });
      await db
        .insert(knowledgeBaseFiles)
        .values({ fileId: `file_${id}`, knowledgeBaseId: spaceId, userId });
      await insertDocument(
        id,
        {
          content: 'quarterly numbers',
          fileId: `file_${id}`,
          knowledgeBaseId: spaceId,
          source: 'document',
          sourceType: 'api',
        },
        null,
      );
    };

    it('lets the agent read a page written in its library, once', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      await insertLibraryPage('docs_page', spaceId);
      const reader = new AgentDocumentModel(db, userId);
      await expect(reader.findByDocumentId(agentId, 'docs_page')).resolves.toBeUndefined();

      await expect(repository.adopt(spaceId, ['docs_page'])).resolves.toBe(1);
      await expect(repository.adopt(spaceId, ['docs_page'])).resolves.toBe(0);

      await expect(reader.findByDocumentId(agentId, 'docs_page')).resolves.toMatchObject({
        content: 'quarterly numbers',
        policyLoad: 'progressive',
      });
      // Listed by when it was edited, not by when the agent got to see it.
      await expect(bindingsOf('docs_page')).resolves.toMatchObject([{ updatedAt: editedAt }]);
    });

    it('binds nothing for a library that is not an agent space', async () => {
      await db.insert(knowledgeBases).values({ id: 'kb_mine', name: 'Mine', userId });
      await insertDocument('docs_mine', { knowledgeBaseId: 'kb_mine' }, null);

      await expect(repository.adopt('kb_mine', ['docs_mine'])).resolves.toBe(0);
      await expect(bindingsOf('docs_mine')).resolves.toEqual([]);
    });

    it('never hands the agent what a share visitor produced', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      await insertDocument(
        'docs_visitor',
        {
          knowledgeBaseId: spaceId,
          metadata: { agentShare: { shareId: 's', topicId: 't', visitorUserId: 'v' } },
        },
        null,
      );

      await expect(repository.adopt(spaceId, ['docs_visitor'])).resolves.toBe(0);
    });

    it('picks up pages missed at write time when the agent runs, in batches', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      for (const id of ['docs_a', 'docs_b', 'docs_c']) await insertLibraryPage(id, spaceId);

      await expect(repository.migrateBatch(agentId, 2)).resolves.toMatchObject({
        adopted: 2,
        done: false,
      });
      await expect(repository.migrateBatch(agentId, 2)).resolves.toMatchObject({
        adopted: 1,
        done: true,
      });
    });

    it('moves a deleted page to the trash: gone everywhere, and restorable', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      await insertLibraryPage('docs_page', spaceId);
      const library = new KnowledgeRepo(db, userId);
      await expect(library.query({ knowledgeBaseId: spaceId })).resolves.toHaveLength(1);

      // Not adopted yet: deleting must still leave something to restore.
      await expect(repository.trash({ id: 'docs_page', knowledgeBaseId: spaceId })).resolves.toBe(
        true,
      );

      const model = new AgentDocumentModel(db, userId);
      await expect(library.query({ knowledgeBaseId: spaceId })).resolves.toEqual([]);
      await expect(repository.list()).resolves.toMatchObject([{ itemCount: 0 }]);
      await expect(model.findByDocumentId(agentId, 'docs_page')).resolves.toBeUndefined();
      await expect(model.listRevokedFromAllAgents(['docs_page'])).resolves.toEqual(['docs_page']);
      // The next run must not take it for a new page.
      await expect(repository.migrateBatch(agentId)).resolves.toMatchObject({ adopted: 0 });

      const [binding] = await bindingsOf('docs_page');
      await model.restore(binding.id);
      await expect(library.query({ knowledgeBaseId: spaceId })).resolves.toHaveLength(1);
      await expect(model.findByDocumentId(agentId, 'docs_page')).resolves.toMatchObject({
        content: 'quarterly numbers',
      });
    });

    it("keeps a trashed page out of its library's search while another agent reads it", async () => {
      const otherAgentId = 'agt_space_reader';
      await db.insert(agents).values({ id: otherAgentId, title: 'Reader', userId });
      const spaceId = (await repository.ensure(agentId))!;
      const otherSpaceId = (await repository.ensure(otherAgentId))!;
      await insertLibraryPage('docs_page', spaceId);
      await insertLibraryPage('docs_kept', spaceId);
      await repository.adopt(spaceId, ['docs_page', 'docs_kept']);
      await db
        .insert(agentDocuments)
        .values({ agentId: otherAgentId, documentId: 'docs_page', userId });
      const found = ['docs_page', 'docs_kept'];
      await expect(
        repository.listSearchable(found, [spaceId]).then((ids) => ids.sort()),
      ).resolves.toEqual(['docs_kept', 'docs_page']);

      await repository.trash({ id: 'docs_page', knowledgeBaseId: spaceId });

      await expect(repository.listSearchable(found, [spaceId])).resolves.toEqual(['docs_kept']);
      await expect(repository.listSearchable(found, [otherSpaceId])).resolves.toEqual([]);

      // A library the user filed the page into is not the agent's to clean up.
      await db.insert(knowledgeBases).values({ id: 'kb_mine', name: 'Mine', userId });
      await db.insert(files).values({
        fileType: 'custom/document',
        id: 'file_page',
        name: 'page',
        size: 1,
        url: 'internal://page',
        userId,
      });
      await db.update(documents).set({ fileId: 'file_page' }).where(eq(documents.id, 'docs_page'));
      await db
        .insert(knowledgeBaseFiles)
        .values({ fileId: 'file_page', knowledgeBaseId: 'kb_mine', userId });
      await expect(
        repository.listSearchable(found, [spaceId, 'kb_mine']).then((ids) => ids.sort()),
      ).resolves.toEqual(['docs_kept', 'docs_page']);
    });

    it('keeps a page its agent may not read out of search, but listed', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      await insertLibraryPage('docs_page', spaceId);
      await repository.adopt(spaceId, ['docs_page']);
      await db
        .update(agentDocuments)
        .set({ accessSelf: 0 })
        .where(eq(agentDocuments.documentId, 'docs_page'));

      await expect(repository.listSearchable(['docs_page'], [spaceId])).resolves.toEqual([]);
      await expect(
        new KnowledgeRepo(db, userId).query({ knowledgeBaseId: spaceId }),
      ).resolves.toHaveLength(1);
    });

    it('leaves deleting to the caller outside an agent space', async () => {
      await db.insert(knowledgeBases).values({ id: 'kb_mine', name: 'Mine', userId });

      await expect(repository.trash({ id: 'x', knowledgeBaseId: 'kb_mine' })).resolves.toBe(false);
      await expect(repository.trash({ id: 'x', knowledgeBaseId: null })).resolves.toBe(false);
    });

    it('names the documents that belong to another agent library', async () => {
      const spaceId = (await repository.ensure(agentId))!;
      await insertDocument('docs_filed', { knowledgeBaseId: spaceId });
      await insertDocument('docs_loose', {}, null);

      await expect(
        repository.listFiledDocumentIds(['docs_filed', 'docs_loose'], 'kb_other'),
      ).resolves.toEqual(['docs_filed']);
      await expect(repository.listFiledDocumentIds(['docs_filed'], spaceId)).resolves.toEqual([]);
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
      expect(result).toEqual({ adopted: 0, done: true, ejected: 0, migrated: 2, skipped: false });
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
        adopted: 0,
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
        adopted: 0,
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
        adopted: 0,
        done: true,
        ejected: 0,
        migrated: 1,
        skipped: false,
      });
      await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
        adopted: 0,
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
          adopted: 0,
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
          adopted: 0,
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
          adopted: 0,
          done: false,
          ejected: 2,
          migrated: 0,
          skipped: false,
        });
        await expect(repository.migrateBatch(agentId, 2)).resolves.toEqual({
          adopted: 0,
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
            adopted: 0,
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
