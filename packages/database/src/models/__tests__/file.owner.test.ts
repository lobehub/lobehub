// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { bindFileOwner } from '../../repositories/fileOwner';
import { KnowledgeRepo } from '../../repositories/knowledge';
import { agents, files, knowledgeBaseFiles, knowledgeBases, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentDocumentModel } from '../agentDocuments';
import { FileModel } from '../file';
import { MessageModel } from '../message';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-owner-user';
const otherUserId = 'file-owner-other-user';

const baseFile = {
  fileType: 'image/png',
  name: 'photo.png',
  size: 10,
  url: 'files/photo.png',
};

const stored = async (id: string) => serverDB.query.files.findFirst({ where: eq(files.id, id) });

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

const insertFiles = (rows: Partial<typeof files.$inferInsert>[]) =>
  serverDB.insert(files).values(rows.map((row) => ({ ...baseFile, userId, ...row })));

afterEach(async () => {
  await deleteTestUsers(serverDB);
});

describe('FileModel.create owner', () => {
  it('records a library file with no owner id', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      owner: { type: 'library' },
    });

    expect(await stored(id)).toMatchObject({ ownerId: null, ownerType: 'library' });
  });

  it('records the owning object, and its kind in the metadata', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      metadata: { width: 10 },
      owner: { id: 'agt_1', kind: 'agent', type: 'avatar' },
    });

    expect(await stored(id)).toMatchObject({
      metadata: { ownerKind: 'agent', width: 10 },
      ownerId: 'agt_1',
      ownerType: 'avatar',
    });
  });

  it('leaves the owner id empty for an owner that does not exist yet', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      owner: { type: 'message' },
    });

    expect(await stored(id)).toMatchObject({ ownerId: null, ownerType: 'message' });
  });
});

describe('bindFileOwner', () => {
  it("binds the caller's files of that type that have no owner yet", async () => {
    await insertFiles([
      { id: 'unbound', ownerType: 'message' },
      { id: 'bound', ownerId: 'msg_old', ownerType: 'message' },
      { id: 'library', ownerType: 'library' },
      { id: 'legacy' },
      { id: 'theirs', ownerType: 'message', userId: otherUserId },
    ]);

    const bound = await bindFileOwner(serverDB, {
      fileIds: ['unbound', 'bound', 'library', 'legacy', 'theirs'],
      owner: { id: 'msg_new', type: 'message' },
      userId,
    });

    expect(bound).toEqual(['unbound']);
    expect(await stored('unbound')).toMatchObject({ ownerId: 'msg_new' });
    // A file re-sent from an earlier message stays with the message it came with.
    expect(await stored('bound')).toMatchObject({ ownerId: 'msg_old' });
    expect(await stored('library')).toMatchObject({ ownerId: null, ownerType: 'library' });
    expect(await stored('legacy')).toMatchObject({ ownerId: null, ownerType: null });
    expect(await stored('theirs')).toMatchObject({ ownerId: null });
  });

  it('binds only files uploaded for the kind of object it names', async () => {
    await insertFiles([
      { id: 'agent-avatar', metadata: { ownerKind: 'agent' }, ownerType: 'avatar' },
      { id: 'workspace-logo', metadata: { ownerKind: 'workspace' }, ownerType: 'avatar' },
    ]);

    const bound = await bindFileOwner(serverDB, {
      fileIds: ['agent-avatar', 'workspace-logo'],
      owner: { id: 'agt_1', kind: 'agent', type: 'avatar' },
      userId,
    });

    expect(bound).toEqual(['agent-avatar']);
    expect(await stored('workspace-logo')).toMatchObject({ ownerId: null });
  });

  it('binds nothing for no files', async () => {
    expect(
      await bindFileOwner(serverDB, {
        fileIds: [],
        owner: { id: 'msg_1', type: 'message' },
        userId,
      }),
    ).toEqual([]);
  });
});

describe('binding an upload to the agent document made from it', () => {
  it('binds a file uploaded into the documents, not a library file imported there', async () => {
    await serverDB.insert(agents).values({ id: 'agt_docs', userId });
    await insertFiles([
      { id: 'uploaded', ownerType: 'document' },
      { id: 'from-library', ownerType: 'library' },
    ]);
    const model = new AgentDocumentModel(serverDB, userId);
    const fileBacked = (fileId: string) =>
      model.create('agt_docs', `${fileId}.png`, '', {
        fileId,
        fileType: 'image/png',
        source: `files/${fileId}.png`,
        sourceType: 'file',
        title: fileId,
      });

    const uploaded = await fileBacked('uploaded');
    await fileBacked('from-library');

    expect(await stored('uploaded')).toMatchObject({ ownerId: uploaded.documentId });
    expect(await stored('from-library')).toMatchObject({ ownerId: null, ownerType: 'library' });
  });
});

describe('the Drive lists only library files', () => {
  beforeEach(async () => {
    await insertFiles([
      { id: 'drive', ownerType: 'library' },
      { id: 'legacy' },
      { id: 'attachment', ownerId: 'msg_1', ownerType: 'message' },
      { id: 'attachment-in-kb', ownerId: 'msg_1', ownerType: 'message' },
    ]);
    await serverDB.insert(knowledgeBases).values({ id: 'kb_owner', name: 'Notes', userId });
    await serverDB
      .insert(knowledgeBaseFiles)
      .values({ fileId: 'attachment-in-kb', knowledgeBaseId: 'kb_owner', userId });
  });

  it('lists library and legacy files, not attachments, while a knowledge base keeps its files', async () => {
    const model = new FileModel(serverDB, userId);
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

    expect(ids(await model.query({ showFilesInKnowledgeBase: true }))).toEqual(['drive', 'legacy']);
    expect(ids(await model.query({ knowledgeBaseId: 'kb_owner' }))).toEqual(['attachment-in-kb']);
  });

  it('applies the same rule to the resource listing', async () => {
    const repo = new KnowledgeRepo(serverDB, userId);
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

    expect(ids(await repo.query({ showFilesInKnowledgeBase: true }))).toEqual(['drive', 'legacy']);
    expect(ids(await repo.query({ knowledgeBaseId: 'kb_owner' }))).toEqual(['attachment-in-kb']);
  });
});

describe('FileModel.moveToLibrary', () => {
  it("moves the uploader's attachments to the library, never another member's", async () => {
    await insertFiles([
      { id: 'mine', ownerId: 'msg_1', ownerType: 'message' },
      { id: 'theirs', ownerId: 'msg_2', ownerType: 'message', userId: otherUserId },
    ]);

    const moved = await new FileModel(serverDB, userId).moveToLibrary(['mine', 'theirs']);

    expect(moved).toEqual(['mine']);
    expect(await stored('mine')).toMatchObject({ ownerId: null, ownerType: 'library' });
    expect(await stored('theirs')).toMatchObject({ ownerId: 'msg_2', ownerType: 'message' });
  });

  it('lists a saved tool-result or agent-document file in the Drive', async () => {
    await insertFiles([
      { id: 'tool-shot', ownerType: 'message', source: FileSource.ToolResult },
      { id: 'agent-upload', ownerType: 'document', source: FileSource.AgentDocument },
    ]);

    await new FileModel(serverDB, userId).moveToLibrary(['tool-shot', 'agent-upload']);

    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
    expect(ids(await new FileModel(serverDB, userId).query({}))).toEqual([
      'agent-upload',
      'tool-shot',
    ]);
    expect(ids(await new KnowledgeRepo(serverDB, userId).query({}))).toEqual([
      'agent-upload',
      'tool-shot',
    ]);
  });

  it("keeps a saved file when its former owner's cleanup runs", async () => {
    await insertFiles([
      { id: 'agent-upload', ownerType: 'document', source: FileSource.AgentDocument },
      { id: 'generated', ownerType: 'generation', source: FileSource.ImageGeneration },
    ]);
    const model = new FileModel(serverDB, userId);
    await model.moveToLibrary(['agent-upload', 'generated']);

    // Deleting the agent document reclaims its upload by source; deleting the
    // generation reclaims its files once nothing references them.
    await model.deleteUnreferenced('agent-upload', { source: FileSource.AgentDocument });
    await model.deleteMany(['generated'], true, { onlyUnreferenced: true });

    expect(await stored('agent-upload')).toBeDefined();
    expect(await stored('generated')).toMatchObject({
      ownerType: 'library',
      source: FileSource.ImageGeneration,
    });
  });

  it('leaves files that belong to a system object, such as an artboard', async () => {
    await insertFiles([
      {
        id: 'artboard-file',
        metadata: { ownerKind: 'artboard' },
        ownerType: 'other',
        source: FileSource.Artboard,
      },
    ]);

    expect(await new FileModel(serverDB, userId).moveToLibrary(['artboard-file'])).toEqual([]);
    expect(await stored('artboard-file')).toMatchObject({
      ownerType: 'other',
      source: FileSource.Artboard,
    });
  });
});

describe('binding attachments when their message is created', () => {
  it('binds the message attachments the message carries', async () => {
    await insertFiles([
      { id: 'attachment', ownerType: 'message' },
      { id: 'from-drive', ownerType: 'library' },
    ]);

    const message = await new MessageModel(serverDB, userId).create({
      content: 'see attached',
      files: ['attachment', 'from-drive'],
      role: 'user',
    });

    expect(await stored('attachment')).toMatchObject({ ownerId: message.id });
    expect(await stored('from-drive')).toMatchObject({ ownerId: null, ownerType: 'library' });
  });
});
