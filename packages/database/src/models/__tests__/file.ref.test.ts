// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { bindFileRef } from '../../repositories/fileRef';
import { ATTACHED_ON_UPLOAD_MS } from '../../repositories/fileRefBackfill';
import { KnowledgeRepo } from '../../repositories/knowledge';
import { agents, files, knowledgeBaseFiles, knowledgeBases, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentDocumentModel } from '../agentDocuments';
import { FileModel } from '../file';
import { MessageModel } from '../message';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-ref-user';
const otherUserId = 'file-ref-other-user';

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

describe('FileModel.create ref', () => {
  it('records a library file with no ref id', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      ref: { type: 'library' },
    });

    expect(await stored(id)).toMatchObject({ refId: null, refType: 'library' });
  });

  it('records the owning object, and its kind in the metadata', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      metadata: { width: 10 },
      ref: { id: 'agt_1', kind: 'agent', type: 'avatar' },
    });

    expect(await stored(id)).toMatchObject({
      metadata: { refKind: 'agent', width: 10 },
      refId: 'agt_1',
      refType: 'avatar',
    });
  });

  it('marks a library ref the server chose because the upload named none', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      metadata: { width: 10 },
      ref: { defaulted: true, type: 'library' },
    });

    expect(await stored(id)).toMatchObject({
      metadata: { refDefaulted: true, width: 10 },
      refId: null,
      refType: 'library',
    });
  });

  it('leaves the ref id empty for a ref that does not exist yet', async () => {
    const { id } = await new FileModel(serverDB, userId).create({
      ...baseFile,
      ref: { type: 'message' },
    });

    expect(await stored(id)).toMatchObject({ refId: null, refType: 'message' });
  });
});

describe('bindFileRef', () => {
  it("binds the caller's files of that type that have no ref yet", async () => {
    await insertFiles([
      { id: 'unbound', refType: 'message' },
      { id: 'bound', refId: 'msg_old', refType: 'message' },
      { id: 'library', refType: 'library' },
      { id: 'legacy' },
      { id: 'theirs', refType: 'message', userId: otherUserId },
    ]);

    const bound = await bindFileRef(serverDB, {
      fileIds: ['unbound', 'bound', 'library', 'legacy', 'theirs'],
      ref: { id: 'msg_new', type: 'message' },
      userId,
    });

    expect(bound).toEqual(['unbound']);
    expect(await stored('unbound')).toMatchObject({ refId: 'msg_new' });
    // A file re-sent from an earlier message stays with the message it came with.
    expect(await stored('bound')).toMatchObject({ refId: 'msg_old' });
    expect(await stored('library')).toMatchObject({ refId: null, refType: 'library' });
    expect(await stored('legacy')).toMatchObject({ refId: null, refType: null });
    expect(await stored('theirs')).toMatchObject({ refId: null });
  });

  it('binds only files uploaded for the kind of object it names', async () => {
    await insertFiles([
      { id: 'agent-avatar', metadata: { refKind: 'agent' }, refType: 'avatar' },
      { id: 'workspace-logo', metadata: { refKind: 'workspace' }, refType: 'avatar' },
    ]);

    const bound = await bindFileRef(serverDB, {
      fileIds: ['agent-avatar', 'workspace-logo'],
      ref: { id: 'agt_1', kind: 'agent', type: 'avatar' },
      userId,
    });

    expect(bound).toEqual(['agent-avatar']);
    expect(await stored('workspace-logo')).toMatchObject({ refId: null });
  });

  // Lobot uploads name no ref, so the server files them as library material; sending one in a
  // message must still list it under that message, not leave it in the Drive.
  it('claims a fresh upload that named no ref for the message that sends it', async () => {
    const stale = new Date(Date.now() - ATTACHED_ON_UPLOAD_MS - 60_000);
    await insertFiles([
      { id: 'defaulted', metadata: { refDefaulted: true, width: 10 }, refType: 'library' },
      { id: 'chosen-library', refType: 'library' },
      { id: 'filed', metadata: { refDefaulted: true }, refType: 'library' },
      { createdAt: stale, id: 'old', metadata: { refDefaulted: true }, refType: 'library' },
      {
        id: 'theirs',
        metadata: { refDefaulted: true },
        refType: 'library',
        userId: otherUserId,
      },
    ]);
    await serverDB.insert(knowledgeBases).values({ id: 'kb_claim', name: 'Notes', userId });
    await serverDB
      .insert(knowledgeBaseFiles)
      .values({ fileId: 'filed', knowledgeBaseId: 'kb_claim', userId });

    const bound = await bindFileRef(serverDB, {
      fileIds: ['defaulted', 'chosen-library', 'filed', 'old', 'theirs'],
      ref: { id: 'cmsg_1', type: 'channel_message' },
      userId,
    });

    expect(bound).toEqual(['defaulted']);
    expect(await stored('defaulted')).toMatchObject({
      metadata: { width: 10 },
      refId: 'cmsg_1',
      refType: 'channel_message',
    });
    expect((await stored('defaulted'))?.metadata).not.toHaveProperty('refDefaulted');
    // A file the user put in the Drive, filed into a library, or kept there a while stays put.
    for (const id of ['chosen-library', 'filed', 'old', 'theirs'])
      expect(await stored(id)).toMatchObject({ refId: null, refType: 'library' });
  });

  it('leaves an upload that named no ref in the Drive when a document uses it', async () => {
    await insertFiles([{ id: 'defaulted', metadata: { refDefaulted: true }, refType: 'library' }]);

    const bound = await bindFileRef(serverDB, {
      fileIds: ['defaulted'],
      ref: { id: 'doc_1', type: 'document' },
      userId,
    });

    expect(bound).toEqual([]);
    expect(await stored('defaulted')).toMatchObject({ refId: null, refType: 'library' });
  });

  it('binds nothing for no files', async () => {
    expect(
      await bindFileRef(serverDB, {
        fileIds: [],
        ref: { id: 'msg_1', type: 'message' },
        userId,
      }),
    ).toEqual([]);
  });
});

describe('binding an upload to the agent document made from it', () => {
  it('binds a file uploaded into the documents, not a library file imported there', async () => {
    await serverDB.insert(agents).values({ id: 'agt_docs', userId });
    await insertFiles([
      { id: 'uploaded', refType: 'document' },
      { id: 'from-library', refType: 'library' },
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

    expect(await stored('uploaded')).toMatchObject({ refId: uploaded.documentId });
    expect(await stored('from-library')).toMatchObject({ refId: null, refType: 'library' });
  });
});

describe('the Drive lists only library files', () => {
  beforeEach(async () => {
    await insertFiles([
      { id: 'drive', refType: 'library' },
      { id: 'legacy' },
      { id: 'attachment', refId: 'msg_1', refType: 'message' },
      { id: 'attachment-in-kb', refId: 'msg_1', refType: 'message' },
    ]);
    await serverDB.insert(knowledgeBases).values({ id: 'kb_ref', name: 'Notes', userId });
    await serverDB
      .insert(knowledgeBaseFiles)
      .values({ fileId: 'attachment-in-kb', knowledgeBaseId: 'kb_ref', userId });
  });

  it('lists library and legacy files, not attachments, while a knowledge base keeps its files', async () => {
    const model = new FileModel(serverDB, userId);
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

    expect(ids(await model.query({ showFilesInKnowledgeBase: true }))).toEqual(['drive', 'legacy']);
    expect(ids(await model.query({ knowledgeBaseId: 'kb_ref' }))).toEqual(['attachment-in-kb']);
  });

  it('applies the same rule to the resource listing', async () => {
    const repo = new KnowledgeRepo(serverDB, userId);
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

    expect(ids(await repo.query({ showFilesInKnowledgeBase: true }))).toEqual(['drive', 'legacy']);
    expect(ids(await repo.query({ knowledgeBaseId: 'kb_ref' }))).toEqual(['attachment-in-kb']);
  });
});

describe('FileModel.moveToLibrary', () => {
  it("moves the uploader's attachments to the library, never another member's", async () => {
    await insertFiles([
      { id: 'mine', refId: 'msg_1', refType: 'message' },
      { id: 'theirs', refId: 'msg_2', refType: 'message', userId: otherUserId },
    ]);

    const moved = await new FileModel(serverDB, userId).moveToLibrary(['mine', 'theirs']);

    expect(moved).toEqual(['mine']);
    expect(await stored('mine')).toMatchObject({ refId: null, refType: 'library' });
    expect(await stored('theirs')).toMatchObject({ refId: 'msg_2', refType: 'message' });
  });

  it('lists a saved tool-result or agent-document file in the Drive', async () => {
    await insertFiles([
      { id: 'tool-shot', refType: 'message', source: FileSource.ToolResult },
      { id: 'agent-upload', refType: 'document', source: FileSource.AgentDocument },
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

  it("keeps a saved file when its former ref's cleanup runs", async () => {
    await insertFiles([
      { id: 'agent-upload', refType: 'document', source: FileSource.AgentDocument },
      { id: 'generated', refType: 'generation', source: FileSource.ImageGeneration },
    ]);
    const model = new FileModel(serverDB, userId);
    await model.moveToLibrary(['agent-upload', 'generated']);

    // Deleting the agent document reclaims its upload by source; deleting the
    // generation reclaims its files once nothing references them.
    await model.deleteUnreferenced('agent-upload', { source: FileSource.AgentDocument });
    await model.deleteMany(['generated'], true, { onlyUnreferenced: true });

    expect(await stored('agent-upload')).toBeDefined();
    expect(await stored('generated')).toMatchObject({
      refType: 'library',
      source: FileSource.ImageGeneration,
    });
  });

  it('leaves files that belong to a system object, such as an artboard', async () => {
    await insertFiles([
      {
        id: 'artboard-file',
        metadata: { refKind: 'artboard' },
        refType: 'other',
        source: FileSource.Artboard,
      },
    ]);

    expect(await new FileModel(serverDB, userId).moveToLibrary(['artboard-file'])).toEqual([]);
    expect(await stored('artboard-file')).toMatchObject({
      refType: 'other',
      source: FileSource.Artboard,
    });
  });
});

describe('binding attachments when their message is created', () => {
  it('binds the message attachments the message carries', async () => {
    await insertFiles([
      { id: 'attachment', refType: 'message' },
      { id: 'from-drive', refType: 'library' },
    ]);

    const message = await new MessageModel(serverDB, userId).create({
      content: 'see attached',
      files: ['attachment', 'from-drive'],
      role: 'user',
    });

    expect(await stored('attachment')).toMatchObject({ refId: message.id });
    expect(await stored('from-drive')).toMatchObject({ refId: null, refType: 'library' });
  });
});

// A desktop app from before it named a source uploads every image the agent opens (each
// Computer Use screenshot) with no ref, and the Drive filled up with them.
describe('binding the images a tool call returned', () => {
  const toolCall = {
    content: '[Image: shot.webp]',
    plugin: {
      apiName: 'readFile',
      arguments: '{}',
      identifier: 'lobe-local-system',
      type: 'builtin' as const,
    },
    role: 'tool' as const,
    tool_call_id: 'call_shot',
  };
  const images = [{ fileId: 'shot', mediaType: 'image/webp', url: 'files/shot.webp' }];
  const driveIds = async () =>
    (await new KnowledgeRepo(serverDB, userId).query({})).map((row) => row.id).sort();

  beforeEach(async () => {
    await insertFiles([
      { id: 'shot', metadata: { refDefaulted: true }, refType: 'library' },
      { id: 'mine', refType: 'library' },
    ]);
    expect(await driveIds()).toEqual(['mine', 'shot']);
  });

  it('takes them out of the Drive when the tool message is created with its result', async () => {
    const message = await new MessageModel(serverDB, userId).create({
      ...toolCall,
      pluginState: { images },
    });

    expect(await stored('shot')).toMatchObject({ refId: message.id, refType: 'message' });
    expect(await driveIds()).toEqual(['mine']);
  });

  it('takes them out of the Drive when the result arrives later', async () => {
    const model = new MessageModel(serverDB, userId);
    const message = await model.create({ ...toolCall, content: '' });

    const result = await model.updateToolMessage(message.id, {
      content: toolCall.content,
      pluginState: { images },
    });

    expect(result).toMatchObject({ applied: true, success: true });
    expect(await stored('shot')).toMatchObject({ refId: message.id, refType: 'message' });
    expect(await driveIds()).toEqual(['mine']);
  });

  it('leaves a file the user put in the Drive there when a tool shows it', async () => {
    await new MessageModel(serverDB, userId).create({
      ...toolCall,
      pluginState: { images: [{ ...images[0], fileId: 'mine' }, null, { url: 'x' }] },
    });

    expect(await stored('mine')).toMatchObject({ refId: null, refType: 'library' });
  });
});
