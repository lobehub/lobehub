// @vitest-environment node
import { sharedConversationDocumentAccessScope } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  users,
} from '../../../schemas';
import { DOCUMENT_FOLDER_TYPE } from '../../../schemas/file';
import type { LobeChatDatabase } from '../../../type';
import { AgentDocumentModel, PolicyLoad } from '../agentDocument';

const userId = 'agent-document-audience-user';
const strangerId = 'agent-document-audience-stranger';
const agentId = 'agent-document-audience-agent';
const otherAgentId = 'agent-document-audience-other';

const db: LobeChatDatabase = await getTestDB();

/** The owner's own conversations. */
const own = new AgentDocumentModel(db, userId);
/** A conversation other people can see. */
const shared = new AgentDocumentModel(db, userId, undefined, sharedConversationDocumentAccessScope);

const create = (filename: string) => own.create(agentId, filename, `${filename} body`);

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: userId }, { id: strangerId }]);
  await db.insert(agents).values([
    { id: agentId, userId },
    { id: otherAgentId, userId },
  ]);
});

describe('AgentDocumentModel audience', () => {
  it('keeps documents without an audience usable everywhere', async () => {
    const doc = await create('notes.md');

    expect(await shared.findById(doc.id)).toBeDefined();
    const [listed] = await shared.listByAgent(agentId);
    expect(listed).toMatchObject({ audience: 'all', policyLoad: PolicyLoad.PROGRESSIVE });
  });

  it('hides a private document from every read of a shared conversation', async () => {
    const secret = await create('salary.md');
    const open = await create('handbook.md');
    await own.updateToolLoadRule(secret.id, { audience: 'private', mode: 'always' });

    expect(await shared.findById(secret.id)).toBeUndefined();
    expect(await shared.findByFilename(agentId, 'salary.md')).toBeUndefined();
    expect(await shared.findByDocumentId(agentId, secret.documentId)).toBeUndefined();
    expect((await shared.listByAgent(agentId)).map(({ id }) => id)).toEqual([open.id]);
    expect((await shared.findContextByAgent(agentId)).map(({ id }) => id)).toEqual([open.id]);

    expect((await own.listByAgent(agentId)).map(({ id }) => id).sort()).toEqual(
      [secret.id, open.id].sort(),
    );
    expect(
      (await own.findContextByAgent(agentId)).find(({ id }) => id === secret.id)?.content,
    ).toBe('salary.md body');
  });

  it('refuses to change a private document from a shared conversation', async () => {
    const secret = await create('salary.md');
    await own.updateToolLoadRule(secret.id, { audience: 'private' });

    expect(await shared.updateToolLoadRule(secret.id, { audience: 'all' })).toBeUndefined();
    await shared.update(secret.id, { content: 'overwritten' });

    const [row] = await db.select().from(documents).where(eq(documents.id, secret.documentId));
    expect(row.content).toBe('salary.md body');
    expect((await own.listByAgent(agentId))[0].audience).toBe('private');
  });

  it('reports a change that takes the document out of the shared conversation', async () => {
    const doc = await create('decisions.md');

    const updated = await shared.updateToolLoadRule(doc.id, { mode: 'always' });

    expect(updated).toMatchObject({
      policy: { context: { audience: 'private' } },
      policyLoad: PolicyLoad.ALWAYS,
    });
    expect(await shared.findById(doc.id)).toBeUndefined();
  });

  it('reports a private binding as unreadable, not as one that never existed', async () => {
    const secret = await create('salary.md');
    await own.updateToolLoadRule(secret.id, { audience: 'private' });

    const [state] = await shared.listBindingStatesByRefs(agentId, [secret.documentId]);
    expect(state).toEqual({
      accessSelf: 0,
      deletedAt: null,
      documentId: secret.documentId,
      id: secret.id,
    });
    expect((await own.listBindingStatesByRefs(agentId, [secret.id]))[0].accessSelf).not.toBe(0);
    // Withdrawn from this conversation, not from the user: nothing was deleted.
    expect(await shared.listRevokedFromAllAgents([secret.documentId])).toEqual([]);
  });

  it('names hidden documents only in a shared conversation', async () => {
    const secret = await create('salary.md');
    await own.updateToolLoadRule(secret.id, { audience: 'private' });

    expect(await shared.listHiddenDocumentIds([secret.documentId], agentId)).toEqual([
      secret.documentId,
    ]);
    expect(await own.listHiddenDocumentIds([secret.documentId], agentId)).toEqual([]);
  });

  describe('listPrivateDocumentIds', () => {
    it('matches by document and by the file behind it', async () => {
      const secret = await create('contract.pdf');
      const open = await create('handbook.md');
      await db.insert(files).values({
        fileType: 'application/pdf',
        id: 'file_audience',
        name: 'contract.pdf',
        size: 1,
        url: 'contract.pdf',
        userId,
      });
      await db
        .update(documents)
        .set({ fileId: 'file_audience' })
        .where(eq(documents.id, secret.documentId));
      await own.updateToolLoadRule(secret.id, { audience: 'private' });

      const ids = [secret.documentId, open.documentId, 'file_audience', 'file_missing'];
      expect(await own.listPrivateDocumentIds(ids, agentId)).toEqual([
        secret.documentId,
        'file_audience',
      ]);
      expect(await own.listPrivateDocumentIds([], agentId)).toEqual([]);
    });

    describe('for a file with several rows', () => {
      const parsedId = 'docs_audience_parsed';

      beforeEach(async () => {
        await db.insert(files).values({
          fileType: 'application/pdf',
          id: 'file_audience',
          name: 'contract.pdf',
          size: 1,
          url: 'contract.pdf',
          userId,
        });
        // Parsing an upload writes a row of its own, apart from any import into an agent.
        await db.insert(documents).values({
          content: 'parsed text',
          fileId: 'file_audience',
          fileType: 'application/pdf',
          id: parsedId,
          source: 'contract.pdf',
          sourceType: 'file',
          totalCharCount: 11,
          totalLineCount: 1,
          userId,
        });
      });

      const importFile = async (filename: string) => {
        const imported = await create(filename);
        await db
          .update(documents)
          .set({ fileId: 'file_audience' })
          .where(eq(documents.id, imported.documentId));
        return imported;
      };

      it('covers the parsed text as well as the import', async () => {
        const imported = await importFile('contract.pdf');
        expect(await own.listPrivateDocumentIds([parsedId], agentId)).toEqual([]);

        await own.updateToolLoadRule(imported.id, { audience: 'private' });
        expect(await own.listPrivateDocumentIds([parsedId], agentId)).toEqual([parsedId]);
      });

      it('lets another import of the agent open the file, but not the private row', async () => {
        const secret = await importFile('contract.pdf');
        await importFile('contract copy.pdf');
        await own.updateToolLoadRule(secret.id, { audience: 'private' });

        expect(
          await own.listPrivateDocumentIds([parsedId, 'file_audience', secret.documentId], agentId),
        ).toEqual([secret.documentId]);
      });

      it('finds the library a private file would be deleted with', async () => {
        await db.insert(knowledgeBases).values([
          { id: 'kb_audience', name: 'Contracts', userId },
          { id: 'kb_other', name: 'Other', userId },
        ]);
        await db
          .insert(knowledgeBaseFiles)
          .values({ fileId: 'file_audience', knowledgeBaseId: 'kb_audience', userId });
        const imported = await importFile('contract.pdf');
        expect(await own.hasPrivateDocumentsInLibrary('kb_audience')).toBe(false);

        await own.updateToolLoadRule(imported.id, { audience: 'private' });
        expect(await own.hasPrivateDocumentsInLibrary('kb_audience')).toBe(true);
        expect(await own.hasPrivateDocumentsInLibrary('kb_other')).toBe(false);
      });
    });

    it('lets the wider audience of the agent itself win over another agent', async () => {
      const secret = await create('plan.md');
      await own.updateToolLoadRule(secret.id, { audience: 'private' });
      await own.associate({ agentId: otherAgentId, documentId: secret.documentId });

      expect(await own.listPrivateDocumentIds([secret.documentId], agentId)).toHaveLength(1);
      expect(await own.listPrivateDocumentIds([secret.documentId], otherAgentId)).toEqual([]);
      expect(await own.listPrivateDocumentIds([secret.documentId])).toHaveLength(1);
    });

    it('says nothing about the documents of another user', async () => {
      const secret = await create('salary.md');
      await own.updateToolLoadRule(secret.id, { audience: 'private' });

      const stranger = new AgentDocumentModel(db, strangerId);
      expect(await stranger.listPrivateDocumentIds([secret.documentId])).toEqual([]);
    });
  });
});

describe('AgentDocumentModel tree checks', () => {
  it('finds the parent of a private document, in a shared conversation too', async () => {
    const folder = await own.create(agentId, 'projects', '', {
      fileType: DOCUMENT_FOLDER_TYPE,
      title: 'projects',
    });
    const child = await own.create(agentId, 'plan.md', 'plan', { parentId: folder.documentId });
    await own.updateToolLoadRule(child.id, { audience: 'private' });

    expect(await own.findParentDocumentId(agentId, child.documentId)).toBe(folder.documentId);
    expect(await shared.findParentDocumentId(agentId, child.documentId)).toBe(folder.documentId);
    expect(await shared.findParentDocumentId(agentId, folder.documentId)).toBeNull();
    expect(await shared.findParentDocumentId(agentId, 'docs_missing')).toBeNull();
  });

  it('reports a private document below a root only to a shared conversation', async () => {
    const folder = await own.create(agentId, 'plans', '', {
      fileType: DOCUMENT_FOLDER_TYPE,
      title: 'plans',
    });
    const child = await own.create(agentId, 'secret.md', 'secret', {
      parentId: folder.documentId,
    });
    await own.updateToolLoadRule(child.id, { audience: 'private' });

    expect(await shared.hasHiddenDescendants(agentId, folder.documentId)).toBe(true);
    expect(await own.hasHiddenDescendants(agentId, folder.documentId)).toBe(false);

    await own.updateToolLoadRule(child.id, { audience: 'all' });
    expect(await shared.hasHiddenDescendants(agentId, folder.documentId)).toBe(false);
  });
});
