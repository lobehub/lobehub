import { beforeEach, describe, expect, it } from 'vitest';

import {
  agentDocuments,
  agents,
  DOCUMENT_FOLDER_TYPE,
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { FtsSearchRepo } from '../index';

const userId = 'agent-trash-search-user';
const workspaceId = 'agent-trash-search-workspace';

export interface FtsSearchAgentTrashBehaviorOptions {
  createRepo: (db: LobeChatDatabase, userId: string, workspaceId?: string) => FtsSearchRepo;
  db: LobeChatDatabase;
}

/** Provider-neutral behaviour for what an agent's library has in its trash. */
export const describeFtsSearchAgentTrashBehavior = ({
  createRepo,
  db,
}: FtsSearchAgentTrashBehaviorOptions) => {
  describe.each([
    ['personal', undefined],
    ['workspace', workspaceId],
  ])("search - an agent library's trash (%s)", (_, scopedWorkspaceId) => {
    const scope = { userId, workspaceId: scopedWorkspaceId };
    const repo = createRepo(db, userId, scopedWorkspaceId);

    const insertPage = async (
      id: string,
      binding: Partial<typeof agentDocuments.$inferInsert> = {},
      overrides: Partial<typeof documents.$inferInsert> = {},
    ) => {
      await db.insert(documents).values({
        ...scope,
        // The more often the word appears, the higher the page ranks.
        content: 'kestrel '.repeat(8),
        fileType: 'custom/document',
        id,
        knowledgeBaseId: 'kb_space',
        source: 'document',
        sourceType: 'api',
        title: `kestrel ${id}`,
        totalCharCount: 0,
        totalLineCount: 0,
        ...overrides,
      });
      await db
        .insert(agentDocuments)
        .values({ ...scope, agentId: 'agt_owner', documentId: id, ...binding });
    };

    const searchLibraries = async (knowledgeBaseIds: string[], limit?: number) =>
      (await repo.searchKnowledgeBaseDocuments('kestrel', knowledgeBaseIds, limit)).map(
        ({ documentId, knowledgeBaseId }) => [documentId, knowledgeBaseId],
      );

    beforeEach(async () => {
      await db.delete(users);
      await db.insert(users).values({ id: userId });
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
      await db.insert(agents).values([
        { ...scope, id: 'agt_owner', title: 'Owner' },
        { ...scope, id: 'agt_reader', title: 'Reader' },
      ]);
      await db.insert(knowledgeBases).values([
        {
          ...scope,
          id: 'kb_space',
          name: 'Owner',
          settings: { owner: { id: 'agt_owner', type: 'agent' } },
          type: 'agent',
        },
        { ...scope, id: 'kb_mine', name: 'Mine' },
      ]);
    });

    it('gives deleted pages no result slot, even if another agent reads them', async () => {
      for (const id of ['docs_a', 'docs_b', 'docs_c']) {
        await insertPage(id, { deletedAt: new Date() });
        await db.insert(agentDocuments).values({ ...scope, agentId: 'agt_reader', documentId: id });
      }
      await insertPage('docs_kept', {}, { content: 'One kestrel among many other words' });

      expect(await searchLibraries(['kb_space'], 1)).toEqual([['docs_kept', 'kb_space']]);
    });

    it('still finds a deleted page through a library the user filed it into', async () => {
      await db.insert(files).values({
        ...scope,
        fileType: 'custom/document',
        id: 'file_page',
        name: 'page',
        size: 1,
        url: 'internal://page',
      });
      await db.insert(knowledgeBaseFiles).values([
        { ...scope, fileId: 'file_page', knowledgeBaseId: 'kb_mine' },
        { ...scope, fileId: 'file_page', knowledgeBaseId: 'kb_space' },
      ]);
      await insertPage('docs_page', { deletedAt: new Date() }, { fileId: 'file_page' });

      expect(await searchLibraries(['kb_space'])).toEqual([]);
      expect(await searchLibraries(['kb_space', 'kb_mine'])).toEqual([['docs_page', 'kb_mine']]);
    });

    it('does not hand an agent a page it may not read, but lets the user find it', async () => {
      await insertPage('docs_disabled', { accessSelf: 0 });

      expect(await searchLibraries(['kb_space'])).toEqual([]);
      expect(await repo.search({ query: 'kestrel', type: 'page' })).toMatchObject([
        { id: 'docs_disabled' },
      ]);
    });

    it('leaves deleted pages and folders out of the global search', async () => {
      const folder = { fileType: DOCUMENT_FOLDER_TYPE };
      await insertPage('docs_page', { deletedAt: new Date() });
      await insertPage('docs_page_kept');
      await insertPage('docs_folder', { deletedAt: new Date() }, folder);
      await insertPage('docs_folder_kept', {}, folder);

      const found = async (type: 'folder' | 'page') =>
        (await repo.search({ query: 'kestrel', type })).map(({ id }) => id);

      expect(await found('page')).toEqual(['docs_page_kept']);
      expect(await found('folder')).toEqual(['docs_folder_kept']);
    });
  });
};
