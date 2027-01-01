// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { FileDeletionRepository } from '../../repositories/fileDeletion';
import { agents, documentHistories, documents, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { registerDocumentBodySweeper } from '../../utils/documentBody';
import { AgentDocumentModel } from '../agentDocuments';
import { FileModel } from '../file';
import { UserModel } from '../user';
import { WorkspaceModel } from '../workspace';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-body-release-user';
const agentId = 'document-body-release-agent';
const sweeper = vi.fn(async (_documentIds: string[]) => {});

const storeBody = (documentId: string) =>
  serverDB
    .update(documents)
    .set({ bodyBytes: 1, bodyKey: `documents/${documentId}/k.json`, editorData: null })
    .where(eq(documents.id, documentId));

const insertDocument = async (id: string, values: Partial<typeof documents.$inferInsert> = {}) => {
  await serverDB.insert(documents).values({
    content: 'body',
    fileType: 'custom/document',
    id,
    source: 'page',
    sourceType: 'api',
    totalCharCount: 4,
    totalLineCount: 1,
    userId,
    ...values,
  });
};

const createFileWithMirror = async (mirrorId: string) => {
  const { id: fileId } = await new FileModel(serverDB, userId).create({
    fileType: 'text/plain',
    name: 'large.txt',
    size: 1,
    url: 'files/large.txt',
  });
  await insertDocument(mirrorId, { fileId, sourceType: 'file' });
  return fileId;
};

beforeEach(async () => {
  sweeper.mockClear();
  registerDocumentBodySweeper(sweeper);
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  registerDocumentBodySweeper(undefined);
  await serverDB.delete(documents);
  await serverDB.delete(workspaces);
  await serverDB.delete(users);
});

describe('hard deletes release the bodies of deleted documents', () => {
  it('purging an agent document releases its stored body', async () => {
    const model = new AgentDocumentModel(serverDB, userId);
    const created = await model.create(agentId, 'large.md', '# Large');
    await storeBody(created.documentId);

    await model.permanentlyDelete(created.id);

    expect(sweeper).toHaveBeenCalledWith([created.documentId]);
  });

  it('does not release anything for documents kept inline', async () => {
    const model = new AgentDocumentModel(serverDB, userId);
    const created = await model.create(agentId, 'small.md', 'small');

    await model.permanentlyDelete(created.id);

    expect(sweeper).not.toHaveBeenCalled();
  });

  it('counts a body kept only by a history version', async () => {
    const model = new AgentDocumentModel(serverDB, userId);
    const created = await model.create(agentId, 'history.md', '# History');
    await serverDB.insert(documentHistories).values({
      bodyBytes: 1,
      bodyKey: `documents/${created.documentId}/old.json`,
      documentId: created.documentId,
      editorData: null,
      saveSource: 'manual',
      savedAt: new Date(),
      userId,
    });

    await model.permanentlyDelete(created.id);

    expect(sweeper).toHaveBeenCalledWith([created.documentId]);
  });

  it('deleting a file through the deletion repository releases its mirror document', async () => {
    const fileId = await createFileWithMirror('docs_release_mirror');
    await storeBody('docs_release_mirror');

    await new FileDeletionRepository(serverDB, userId).deleteMany([fileId]);

    expect(sweeper).toHaveBeenCalledWith(['docs_release_mirror']);
  });

  it('deleting a file through the file model releases its mirror document', async () => {
    const fileId = await createFileWithMirror('docs_release_model_mirror');
    await storeBody('docs_release_model_mirror');

    await new FileModel(serverDB, userId).delete(fileId);

    expect(sweeper).toHaveBeenCalledWith(['docs_release_model_mirror']);
  });

  it('deleting the account releases the bodies its cascade removes', async () => {
    await insertDocument('docs_release_user');
    await storeBody('docs_release_user');
    await insertDocument('docs_release_user_inline');

    await UserModel.deleteUser(serverDB, userId);

    expect(sweeper).toHaveBeenCalledWith(['docs_release_user']);
  });

  it('deleting a workspace releases the bodies its cascade removes', async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: 'ws_release', name: 'WS', primaryOwnerId: userId, slug: 'ws-release' });
    await insertDocument('docs_release_ws', { workspaceId: 'ws_release' });
    await storeBody('docs_release_ws');

    await new WorkspaceModel(serverDB, userId).delete('ws_release');

    expect(sweeper).toHaveBeenCalledWith(['docs_release_ws']);
  });
});
