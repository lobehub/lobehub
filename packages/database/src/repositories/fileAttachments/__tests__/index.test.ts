// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import { files, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { FileAttachmentRepository } from '../index';

const db: LobeChatDatabase = await getTestDB();
const userId = 'file-attachments-user';
const otherUserId = 'file-attachments-other';
const workspaceId = 'ws_file_attachments';
const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 8, minute));

const addFile = (id: string, extra: Partial<typeof files.$inferInsert>) =>
  db.insert(files).values({
    createdAt: at(0),
    fileType: 'image/png',
    id,
    name: `${id}.png`,
    size: 10,
    url: `files/${id}.png`,
    userId,
    ...extra,
  });

const ids = (items: { id: string }[]) => items.map((item) => item.id);

beforeEach(async () => {
  await deleteTestUsers(db);
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(workspaces).values({
    id: workspaceId,
    name: 'Team',
    primaryOwnerId: userId,
    slug: 'team-attachments',
  });
});

afterEach(async () => {
  await deleteTestUsers(db);
});

describe('FileAttachmentRepository', () => {
  beforeEach(async () => {
    await addFile('chat', { createdAt: at(1), ownerType: 'message', size: 100 });
    await addFile('channel', { createdAt: at(2), ownerType: 'channel_message', size: 200 });
    await addFile('page-image', { createdAt: at(3), ownerType: 'document', size: 300 });
    await addFile('avatar', {
      createdAt: at(4),
      metadata: { ownerKind: 'agent' },
      ownerType: 'avatar',
      size: 400,
    });
    await addFile('generated', { createdAt: at(5), ownerType: 'generation', size: 500 });
    await addFile('recording', { createdAt: at(6), ownerType: 'other', size: 600 });
    await addFile('drive', { createdAt: at(7), ownerType: 'library' });
    await addFile('legacy', { createdAt: at(8) });
  });

  it('lists every non-library file under all, newest first, and one owner type per tab', async () => {
    const repo = new FileAttachmentRepository(db, userId);

    expect(ids((await repo.list({ limit: 20 })).items)).toEqual([
      'recording',
      'generated',
      'avatar',
      'page-image',
      'channel',
      'chat',
    ]);
    expect(ids((await repo.list({ category: 'chat', limit: 20 })).items)).toEqual(['chat']);
    expect((await repo.list({ category: 'avatar', limit: 20 })).items).toEqual([
      expect.objectContaining({ id: 'avatar', ownerKind: 'agent', ownerType: 'avatar' }),
    ]);
  });

  it('counts each category and the storage it takes, all of them under all', async () => {
    expect(await new FileAttachmentRepository(db, userId).counts()).toEqual({
      all: { count: 6, size: 2100 },
      avatar: { count: 1, size: 400 },
      channel: { count: 1, size: 200 },
      chat: { count: 1, size: 100 },
      document: { count: 1, size: 300 },
      generation: { count: 1, size: 500 },
      other: { count: 1, size: 600 },
    });
  });

  it("lists only the caller's own uploads, not another member's in the same workspace", async () => {
    await addFile('mine-in-team', { ownerType: 'message', visibility: 'public', workspaceId });
    await addFile('theirs-in-team', {
      ownerType: 'message',
      userId: otherUserId,
      visibility: 'public',
      workspaceId,
    });

    const repo = new FileAttachmentRepository(db, userId, workspaceId);

    expect(ids((await repo.list({ limit: 20 })).items)).toEqual(['mine-in-team']);
    expect((await repo.counts()).all).toEqual({ count: 1, size: 10 });
  });

  it('pages through the list without repeating or skipping rows of the same time', async () => {
    await addFile('same-time-a', { createdAt: at(9), ownerType: 'message' });
    await addFile('same-time-b', { createdAt: at(9), ownerType: 'message' });
    const repo = new FileAttachmentRepository(db, userId);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await repo.list({ category: 'chat', cursor, limit: 2 });
      seen.push(...ids(page.items));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    expect(seen).toEqual(['same-time-b', 'same-time-a', 'chat']);
  });

  it('keeps rows within one millisecond across a page boundary', async () => {
    // Rows written together (one transaction) differ only below the millisecond.
    await addFile('micro-a', {
      createdAt: sql`'2026-06-01T08:10:00.123456Z'::timestamptz` as unknown as Date,
      ownerType: 'message',
    });
    await addFile('micro-b', {
      createdAt: sql`'2026-06-01T08:10:00.123789Z'::timestamptz` as unknown as Date,
      ownerType: 'message',
    });
    const repo = new FileAttachmentRepository(db, userId);

    const first = await repo.list({ category: 'chat', limit: 1 });
    const second = await repo.list({ category: 'chat', cursor: first.nextCursor!, limit: 1 });

    expect([...ids(first.items), ...ids(second.items)].sort()).toEqual(['micro-a', 'micro-b']);
  });
});
