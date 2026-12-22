// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  messages,
  messagesFiles,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import {
  ATTACHED_ON_UPLOAD_MS,
  type BackfillFile,
  decideOwner,
  FileOwnerBackfillRepository,
} from '../index';

const db: LobeChatDatabase = await getTestDB();
const userId = 'file-owner-backfill-user';
const uploadedAt = new Date('2026-06-01T08:00:00Z');
const minutes = (n: number) => new Date(uploadedAt.getTime() + n * 60_000);

const owners = async (ids: string[]) =>
  Object.fromEntries(
    (
      await db
        .select({ id: files.id, ownerId: files.ownerId, ownerType: files.ownerType })
        .from(files)
        .where(inArray(files.id, ids))
    ).map(({ id, ...owner }) => [id, owner]),
  );

const addFile = (id: string, extra: Partial<typeof files.$inferInsert> = {}) =>
  db.insert(files).values({
    createdAt: uploadedAt,
    fileType: 'image/png',
    id,
    name: `${id}.png`,
    size: 1,
    url: `files/${id}.png`,
    userId,
    ...extra,
  });

const sendWith = async (messageId: string, at: Date, fileIds: string[]) => {
  await db
    .insert(messages)
    .values({ content: '', createdAt: at, id: messageId, role: 'user', userId });
  await db.insert(messagesFiles).values(fileIds.map((fileId) => ({ fileId, messageId, userId })));
};

/** One full pass, as the script runs it. */
const runBackfill = async (apply: boolean) => {
  const repo = new FileOwnerBackfillRepository(db);
  let cursor = '';
  let planned = 0;
  let written = 0;
  for (;;) {
    const batch = await repo.nextBatch(cursor, 2);
    if (batch.length === 0) break;
    const planOwners = await repo.plan(batch);
    planned += planOwners.length;
    if (apply) written += await repo.apply(planOwners);
    cursor = batch.at(-1)!.id;
  }
  return { planned, written };
};

beforeEach(async () => {
  await deleteTestUsers(db);
  await db.insert(users).values({ id: userId });
});

afterEach(async () => {
  await deleteTestUsers(db);
});

describe('FileOwnerBackfillRepository', () => {
  it('records a chat attachment by the message that carried it on upload', async () => {
    await addFile('attachment');
    await sendWith('msg_soon', minutes(5), ['attachment']);

    await runBackfill(true);

    expect(await owners(['attachment'])).toEqual({
      attachment: { ownerId: 'msg_soon', ownerType: 'message' },
    });
  });

  it('leaves a Drive file that was attached to a chat later, and a file in a folder', async () => {
    await addFile('drive-file');
    await db.insert(documents).values({
      fileType: 'custom/folder',
      id: 'docs_folder',
      source: 'folder',
      sourceType: 'api',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    });
    await addFile('in-folder', { parentId: 'docs_folder' });
    await sendWith('msg_later', minutes(2 * 24 * 60), ['drive-file']);
    await sendWith('msg_soon', minutes(1), ['in-folder']);

    await runBackfill(true);

    expect(await owners(['drive-file', 'in-folder'])).toEqual({
      'drive-file': { ownerId: null, ownerType: null },
      'in-folder': { ownerId: null, ownerType: null },
    });
  });

  it('leaves a chat attachment someone later put in a library', async () => {
    await addFile('kept');
    await sendWith('msg_soon', minutes(2), ['kept']);
    await db.insert(knowledgeBases).values({ id: 'kb_kept', name: 'Brand assets', userId });
    await db.insert(knowledgeBaseFiles).values({
      createdAt: minutes(30),
      fileId: 'kept',
      knowledgeBaseId: 'kb_kept',
      userId,
    });

    await runBackfill(true);

    expect(await owners(['kept'])).toEqual({ kept: { ownerId: null, ownerType: null } });
  });

  it('decides by the earliest reference', async () => {
    await addFile('first-in-chat');
    await addFile('first-in-library');
    await db.insert(knowledgeBases).values({ id: 'kb_1', name: 'Notes', userId });
    await db.insert(knowledgeBaseFiles).values({
      createdAt: minutes(1),
      fileId: 'first-in-library',
      knowledgeBaseId: 'kb_1',
      userId,
    });
    await sendWith('msg_a', minutes(2), ['first-in-chat', 'first-in-library']);
    await sendWith('msg_b', minutes(3), ['first-in-chat']);

    await runBackfill(true);

    expect(await owners(['first-in-chat', 'first-in-library'])).toEqual({
      'first-in-chat': { ownerId: 'msg_a', ownerType: 'message' },
      'first-in-library': { ownerId: null, ownerType: null },
    });
  });

  it('types a file by the source it was made for, with the id of a reference of that type', async () => {
    await addFile('tool-shot', { source: FileSource.ToolResult });
    await addFile('agent-upload', { source: FileSource.AgentDocument });
    await db.insert(documents).values({
      createdAt: minutes(1),
      fileId: 'agent-upload',
      fileType: 'image/png',
      id: 'docs_agent_upload',
      source: 'files/agent-upload.png',
      sourceType: 'file',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    });

    await runBackfill(true);

    expect(await owners(['tool-shot', 'agent-upload'])).toEqual({
      'agent-upload': { ownerId: 'docs_agent_upload', ownerType: 'document' },
      'tool-shot': { ownerId: null, ownerType: 'message' },
    });
  });

  it('leaves a file nothing references, such as one only shown by its URL', async () => {
    await addFile('avatar-by-url');

    expect(await runBackfill(true)).toEqual({ planned: 0, written: 0 });
    expect(await owners(['avatar-by-url'])).toEqual({
      'avatar-by-url': { ownerId: null, ownerType: null },
    });
  });

  it('writes nothing on a dry run, and nothing more on a second run', async () => {
    await addFile('attachment');
    await sendWith('msg_soon', minutes(5), ['attachment']);

    expect(await runBackfill(false)).toEqual({ planned: 1, written: 0 });
    expect(await owners(['attachment'])).toEqual({
      attachment: { ownerId: null, ownerType: null },
    });

    expect(await runBackfill(true)).toEqual({ planned: 1, written: 1 });
    expect(await runBackfill(true)).toEqual({ planned: 0, written: 0 });
  });

  it('keeps the owner a file was given after the batch was planned', async () => {
    await addFile('attachment');
    await sendWith('msg_soon', minutes(5), ['attachment']);
    const repo = new FileOwnerBackfillRepository(db);
    const planned = await repo.plan(await repo.nextBatch('', 10));

    await db.update(files).set({ ownerType: 'library' }).where(eq(files.id, 'attachment'));

    expect(await repo.apply(planned)).toBe(0);
    expect(await owners(['attachment'])).toEqual({
      attachment: { ownerId: null, ownerType: 'library' },
    });
  });
});

describe('decideOwner', () => {
  const file: BackfillFile = { createdAt: uploadedAt, id: 'f', parentId: null, source: null };

  it('gives generated media to its generation batch and a recording to its meeting', () => {
    expect(decideOwner(file, [{ at: minutes(0), id: 'batch_1', type: 'generation' }])).toEqual({
      ownerId: 'batch_1',
      ownerType: 'generation',
    });
    expect(decideOwner(file, [{ at: minutes(90), id: 'mtg_1', type: 'other' }])).toEqual({
      ownerId: 'mtg_1',
      ownerType: 'other',
    });
  });

  it('gives a Channel attachment to its message only when sent with the upload', () => {
    const sent = (at: Date) => [{ at, id: 'cmsg_1', type: 'channel_message' as const }];

    expect(decideOwner(file, sent(new Date(uploadedAt.getTime() + ATTACHED_ON_UPLOAD_MS)))).toEqual(
      { ownerId: 'cmsg_1', ownerType: 'channel_message' },
    );
    expect(
      decideOwner(file, sent(new Date(uploadedAt.getTime() + ATTACHED_ON_UPLOAD_MS + 1))),
    ).toBeUndefined();
  });

  it('leaves a file whose first reference is a page, an agent or a session', () => {
    expect(decideOwner(file, [{ at: minutes(1), id: 'docs_1', type: 'document' }])).toBeUndefined();
    expect(
      decideOwner(file, [
        { at: null, id: null, type: 'library' },
        { at: minutes(1), id: 'msg_1', type: 'message' },
      ]),
    ).toBeUndefined();
  });
});
