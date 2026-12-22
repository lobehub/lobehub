// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkModel } from '@/database/models/work';
import {
  files,
  globalFiles,
  messages,
  topics,
  users,
  works,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { withDeck } from '../engine';
import { PPTX_MIME } from '../files';
import { SlidesService } from '../index';

const objects = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock('@/server/services/file', async () => {
  const { FileModel } = await import('@/database/models/file');
  class FileService {
    private model;
    constructor(db: any, userId: string, workspaceId?: string) {
      this.model = new FileModel(db, userId, workspaceId);
    }
    getFileAccessUrl = async (file: { id: string }) => `https://files.test/f/${file.id}`;
    getFileByteArray = async (key: string) => objects.get(key)!;
    removeUnreferencedFile = async (id: string, source: any) => {
      const file = await this.model.deleteUnreferenced(id, { source });
      if (file) objects.delete(file.url!);
    };
    uploadFromBuffer = async (
      buffer: Buffer,
      fileType: string,
      key: string,
      _check: unknown,
      options: object,
    ) => {
      objects.set(key, new Uint8Array(buffer));
      const { id } = await this.model.create(
        {
          fileHash: key,
          fileType,
          name: key.split('/').pop()!,
          size: buffer.length,
          url: key,
          ...options,
        } as any,
        true,
      );
      return { fileId: id, key, url: `https://files.test/f/${id}` };
    };
  }
  return { FileService };
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const serverDB = await getTestDB();
const userId = 'slides-service-user';
const topicId = 'slides-service-topic';

const service = (
  run: { messageId?: string; rootOperationId: string; toolCallId: string },
  user = userId,
) => new SlidesService(serverDB, { run: { ...run, topicId }, userId: user });
const editor = () => new SlidesService(serverDB, { userId });

const create = (toolCallId = 'call-create') =>
  service({ rootOperationId: 'op-1', toolCallId }).create({
    slides: [
      { layout: 'cover', subtitle: '增长团队', title: '经营回顾' },
      {
        items: [{ text: '收入同比 +23%' }, { text: '华东 45%' }],
        layout: 'bullets',
        title: '要点',
      },
    ],
    title: 'Q4 经营回顾',
  });

const refOf = (outline: string, text: string) => {
  const lines = outline.slice(0, outline.indexOf(text)).split('\n');
  return lines.findLast((line) => line.startsWith('- ['))!.match(/\[(.+?)\]/)![1];
};

/** What the browser does: edit the current file and upload the result. */
const editInBrowser = async (fileId: string, find: string, replace: string) => {
  const deck = await editor().getDeck(fileId);
  const row = await serverDB.query.files.findFirst({ where: eq(files.id, deck.fileId) });
  const bytes = await withDeck(objects.get(row!.url)!, (handle) => {
    const match = handle.searchText(find)[0] as any;
    const proposal = handle.propose('user', null, [
      {
        end: match.end,
        start: match.start,
        storyId: match.storyId,
        text: replace,
        type: 'replaceText',
      },
    ]);
    handle.acceptProposal(proposal.id);
    return handle.save();
  });
  const { FileService } = await import('@/server/services/file');
  const upload = await new FileService(serverDB, userId).uploadFromBuffer(
    Buffer.from(bytes),
    PPTX_MIME,
    `up/${Math.random()}/deck.pptx`,
    undefined as any,
    { source: 'slides' } as any,
  );
  return { expectedFileId: deck.fileId, fileId: upload.fileId };
};

beforeEach(async () => {
  objects.clear();
  await serverDB.delete(works);
  await serverDB.delete(files);
  await serverDB.delete(globalFiles);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: 'slides-service-other' }]);
  await serverDB.insert(topics).values({ id: topicId, userId });
});

describe('SlidesService', () => {
  it('creates a deck the agent can read back', async () => {
    const deck = await create();
    const reading = await editor().read({ fileId: deck.fileId });

    expect(reading).toMatchObject({ title: 'Q4 经营回顾.pptx', version: 1 });
    expect(reading.outline).toContain('收入同比 +23%');
    expect((await editor().list()).map(({ fileId }) => fileId)).toEqual([deck.fileId]);
  });

  it('saves edits directly in the run that made the deck and proposes them later', async () => {
    const deck = await create();
    const { outline } = await editor().read({ fileId: deck.fileId });
    const edits = (replace: string) => [
      { find: '+23%', op: 'replaceText' as const, replace, shape: refOf(outline, '收入同比') },
    ];

    const same = await service({ rootOperationId: 'op-1', toolCallId: 'call-2' }).edit({
      edits: edits('+24% (+23%)'),
      fileId: deck.fileId,
      summary: 'fix',
    });
    expect(same.proposalId).toBeUndefined();
    expect(same.version).toBe(2);

    const later = await service({ rootOperationId: 'op-2', toolCallId: 'call-3' }).edit({
      edits: edits('+31%'),
      fileId: deck.fileId,
      summary: '更新增速',
    });
    expect(later).toMatchObject({ proposalId: 'op-2:call-3', version: 2 });
    const reading = await editor().read({ fileId: deck.fileId });
    expect(reading.outline).toContain('收入同比 +24% (+23%)');
    expect(reading.proposals).toMatchObject([{ status: 'pending', summary: '更新增速' }]);
  });

  it('gives the agent the edits the user saved by hand', async () => {
    const deck = await create();
    await editor().saveUpload(await editInBrowser(deck.fileId, '华东 45%', '华东 52%'));

    const reading = await service({ rootOperationId: 'op-2', toolCallId: 'c' }).read({
      fileId: deck.fileId,
    });
    expect(reading.outline).toContain('华东 52%');
    expect(reading.version).toBe(2);
  });

  it('refuses a save when the deck moved on, and keeps the newer version', async () => {
    const deck = await create();
    const slow = await editInBrowser(deck.fileId, '45%', '40%');
    const fast = await editInBrowser(deck.fileId, '45%', '52%');
    await editor().saveUpload(fast);

    await expect(editor().saveUpload(slow)).rejects.toMatchObject({ code: 'conflict' });
    expect((await editor().read({ fileId: deck.fileId })).outline).toContain('华东 52%');
  });

  it('answers a repeated save instead of reporting a conflict', async () => {
    const deck = await create();
    const saved = await editInBrowser(deck.fileId, '华东', '华南');
    const first = await editor().saveUpload({ ...saved, sessionId: 'session-1' });
    const again = await editor().saveUpload({ ...saved, sessionId: 'session-1' });

    expect(again).toEqual(first);
    expect(await editor().listVersions(deck.fileId)).toHaveLength(2);
  });

  it('keeps a shared deck readable for everyone after a save', async () => {
    const deck = await create();
    await serverDB.update(files).set({ visibility: 'public' }).where(eq(files.id, deck.fileId));
    const saved = await editInBrowser(deck.fileId, '华东', '华南');
    await editor().saveUpload(saved);

    const row = await serverDB.query.files.findFirst({ where: eq(files.id, saved.fileId) });
    expect(row!.visibility).toBe('public');
  });

  it('removes the file a later save of the same session replaced', async () => {
    const deck = await create();
    const first = await editInBrowser(deck.fileId, '45%', '46%');
    await editor().saveUpload({ ...first, sessionId: 'session-1' });
    const second = await editInBrowser(first.fileId, '46%', '47%');
    await editor().saveUpload({ ...second, sessionId: 'session-1' });

    expect(
      await serverDB.query.files.findFirst({ where: eq(files.id, first.fileId) }),
    ).toBeUndefined();
    expect(await editor().getDeck(first.fileId)).toMatchObject({
      fileId: second.fileId,
      version: 2,
    });
  });

  it('restores an old version as a new one', async () => {
    const deck = await create();
    const saved = await editInBrowser(deck.fileId, '45%', '52%');
    await editor().saveUpload(saved);

    const restored = await editor().restoreVersion({ expectedFileId: saved.fileId, version: 1 });
    expect(restored.version).toBe(3);
    expect((await editor().read({ fileId: deck.fileId })).outline).toContain('华东 45%');
    expect(await editor().listVersions(deck.fileId)).toMatchObject([
      { current: true, version: 3 },
      { byAgent: false, version: 2 },
      { byAgent: true, version: 1 },
    ]);
  });

  it('proposes nothing when one edit of the call fails, and says which', async () => {
    const deck = await create();
    const { outline } = await editor().read({ fileId: deck.fileId });
    const shape = refOf(outline, '收入同比');

    await expect(
      service({ rootOperationId: 'op-2', toolCallId: 'call-3' }).edit({
        edits: [
          { find: '+23%', op: 'replaceText', replace: '+31%', shape },
          { op: 'deleteSlide', slide: 's999' },
        ],
        fileId: deck.fileId,
        summary: 'x',
      }),
    ).rejects.toMatchObject({ code: 'stale', message: expect.stringContaining('Edit 2') });
    expect((await editor().getDeck(deck.fileId)).proposals).toEqual([]);
  });

  it('does not open other people’s decks or files that are not decks', async () => {
    const deck = await create();
    const other = service({ rootOperationId: 'op-9', toolCallId: 'c' }, 'slides-service-other');
    await expect(other.read({ fileId: deck.fileId })).rejects.toMatchObject({ code: 'not_found' });

    await serverDB.insert(files).values({
      fileType: 'text/plain',
      id: 'file_txt',
      name: 'a.txt',
      size: 1,
      url: 'a.txt',
      userId,
    });
    await expect(editor().read({ fileId: 'file_txt' })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('keeps every edit when the provider reuses tool call ids', async () => {
    const deck = await create('call_0');
    const { outline } = await editor().read({ fileId: deck.fileId });
    const shape = refOf(outline, '收入同比');
    await serverDB
      .insert(messages)
      .values([1, 2, 3, 4].map((n) => ({ id: `msg-${n}`, role: 'assistant', userId })));
    const edit = (rootOperationId: string, messageId: string, find: string, replace: string) =>
      service({ messageId, rootOperationId, toolCallId: 'call_0' }).edit({
        edits: [{ find, op: 'replaceText', replace, shape }],
        fileId: deck.fileId,
        summary: replace,
      });

    await edit('op-1', 'msg-1', '+23%', '+24%');
    expect((await edit('op-1', 'msg-2', '+24%', '+25%')).version).toBe(3);
    await edit('op-2', 'msg-3', '+25%', '+26%');
    await edit('op-2', 'msg-4', '+25%', '+27%');

    const reading = await editor().read({ fileId: deck.fileId });
    expect(reading.outline).toContain('+25%');
    expect(reading.proposals.map(({ summary }) => summary)).toEqual(['+26%', '+27%']);
  });

  it('goes on in a session whose last answer got lost, but not over anyone else', async () => {
    const deck = await create();
    const sessionId = 'session-1';
    const lost = await editInBrowser(deck.fileId, '45%', '46%');
    await editor().saveUpload({ ...lost, sessionId });
    // The browser never learned about `lost`, so it still names the first file.
    const next = await editInBrowser(deck.fileId, '46%', '47%');
    await editor().saveUpload({ ...next, expectedFileId: deck.fileId, sessionId });
    expect((await editor().getDeck(deck.fileId)).fileId).toBe(next.fileId);

    // The lost one arrives again, late.
    await expect(editor().saveUpload({ ...lost, sessionId })).rejects.toMatchObject({
      code: expect.stringMatching(/conflict|not_found/),
    });
    const late = await editInBrowser(deck.fileId, '47%', '48%');
    await expect(
      editor().saveUpload({ ...late, expectedFileId: deck.fileId, sessionId: 'session-2' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await editor().read({ fileId: deck.fileId })).outline).toContain('华东 47%');
  });

  it('never removes a version from the history when its save is repeated', async () => {
    const deck = await create();
    const mine = await editInBrowser(deck.fileId, '45%', '46%');
    await editor().saveUpload({ ...mine, sessionId: 'session-1' });
    await editor().saveUpload(await editInBrowser(deck.fileId, '46%', '52%'));

    await expect(editor().saveUpload({ ...mine, sessionId: 'session-1' })).rejects.toMatchObject({
      code: 'conflict',
    });
    const current = await editor().getDeck(deck.fileId);
    await editor().restoreVersion({ expectedFileId: current.fileId, version: 2 });
    expect((await editor().read({ fileId: deck.fileId })).outline).toContain('华东 46%');
  });

  it('leaves no file behind when a save is refused or the deck is deleted', async () => {
    const deck = await create();
    const slow = await editInBrowser(deck.fileId, '45%', '40%');
    const saved = await editInBrowser(deck.fileId, '45%', '52%');
    await editor().saveUpload(saved);
    await expect(editor().saveUpload(slow)).rejects.toMatchObject({ code: 'conflict' });
    const ids = async () =>
      (await serverDB.select({ id: files.id }).from(files)).map(({ id }) => id);
    expect((await ids()).sort()).toEqual([deck.fileId, saved.fileId].sort());

    const model = new WorkModel(serverDB, userId);
    const { workId } = await editor().getDeck(deck.fileId);
    const fileIds = await model.listSlidesFileIds(workId!);
    await model.deleteWork({ id: workId! });
    await editor().deleteFiles(fileIds);
    expect(await ids()).toEqual([]);
  });

  it('loads the pictures of one suggestion, however many others wait', async () => {
    const deck = await create();
    const { FileService } = await import('@/server/services/file');
    const upload = async (name: string) => {
      const bytes = Buffer.concat([PNG, Buffer.alloc(4.5 * 1024 * 1024)]);
      const file = await new FileService(serverDB, userId).uploadFromBuffer(
        bytes,
        'image/png',
        `img/${name}.png`,
      );
      return file.fileId;
    };
    const pictures = [await upload('a'), await upload('b')];
    const { outline } = await editor().read({ fileId: deck.fileId });
    const slide = refOf(outline, '收入同比').split('/')[0];
    const proposals = [];
    for (const [index, fileId] of pictures.entries()) {
      const run = { rootOperationId: 'op-2', toolCallId: `call-${index}` };
      const { proposalId } = await service(run).edit({
        edits: [{ fileId, height: 90, op: 'addImage', slide, width: 90, x: 10, y: 10 }],
        fileId: deck.fileId,
        summary: 'picture',
      });
      proposals.push(proposalId!);
    }

    for (const [index, id] of proposals.entries()) {
      const images = await editor().getProposalImages(deck.fileId, id);
      expect(Object.keys(images)).toEqual([pictures[index]]);
    }
  });

  describe('in a workspace', () => {
    const workspaceId = 'slides-service-ws';
    const member = 'slides-service-other';
    const agent = (agentVisibility: 'private' | 'public', toolCallId = 'call-ws') =>
      new SlidesService(serverDB, {
        agentVisibility,
        run: { rootOperationId: 'op-ws', toolCallId, topicId },
        userId,
        workspaceId,
      });
    const viewer = () => new SlidesService(serverDB, { userId: member, workspaceId });
    const spec = { slides: [{ layout: 'cover' as const, title: 'A' }], title: 'A' };

    beforeEach(async () => {
      await serverDB.delete(workspaces);
      await serverDB
        .insert(workspaces)
        .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: workspaceId });
      await serverDB
        .insert(workspaceMembers)
        .values([userId, member].map((id) => ({ role: 'member', userId: id, workspaceId }) as any));
    });

    it('keeps private decks and images out of a public agent', async () => {
      const mine = await agent('private').create(spec);
      await expect(agent('public').read({ fileId: mine.fileId })).rejects.toMatchObject({
        code: 'not_found',
      });
      expect(await agent('public').list()).toEqual([]);
      expect(await agent('private').list()).toHaveLength(1);

      const shared = await agent('public', 'call-shared').create(spec);
      expect((await viewer().getDeck(shared.fileId)).canEdit).toBe(false);
    });

    it('shares and hides a deck with all its versions', async () => {
      const deck = await agent('public').create(spec);
      const own = new SlidesService(serverDB, { userId, workspaceId });
      await own.restoreVersion({ expectedFileId: deck.fileId, version: 1 });
      const model = new WorkModel(serverDB, userId, workspaceId);

      await model.setSlidesVisibility(deck.fileId, 'private');
      await expect(viewer().getDeck(deck.fileId)).rejects.toMatchObject({ code: 'not_found' });
      await model.setSlidesVisibility(deck.fileId, 'public');
      expect((await viewer().getDeck(deck.fileId)).version).toBe(2);
    });
  });
});
