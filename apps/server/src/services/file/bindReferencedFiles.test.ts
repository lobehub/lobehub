// @vitest-environment node
import { files, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { bindReferencedFiles } from './bindReferencedFiles';

const db: LobeChatDatabase = await getTestDB();
const userId = 'bind-referenced-files-user';

const refOf = async (id: string) =>
  db.query.files.findFirst({
    columns: { refId: true },
    where: eq(files.id, id),
  });

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  const base = { fileType: 'image/png', name: 'a.png', size: 1, userId };
  await db.insert(files).values([
    { ...base, id: 'pasted', refType: 'document', url: 'pages/pasted.png' },
    { ...base, id: 'dropped', refType: 'document', url: 'pages/dropped.png' },
    { ...base, id: 'avatar', metadata: { refKind: 'agent' }, refType: 'avatar', url: 'a.png' },
  ]);
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('bindReferencedFiles', () => {
  it('binds the files a page references by proxy URL or by storage URL', async () => {
    const bound = await bindReferencedFiles(db, {
      ref: { id: 'docs_1', type: 'document' },
      urls: [
        'https://app.example.com/f/pasted',
        'https://bucket.example.com/pages/dropped.png?X-Amz-Signature=sig',
      ],
      userId,
    });

    expect(bound.sort()).toEqual(['dropped', 'pasted']);
    expect(await refOf('pasted')).toEqual({ refId: 'docs_1' });
    expect(await refOf('dropped')).toEqual({ refId: 'docs_1' });
  });

  it('binds the page image when the same bytes were uploaded earlier for a chat', async () => {
    // Re-uploaded bytes share one storage key, and the earlier chat copy comes first.
    const base = { fileType: 'image/png', name: 'b.png', size: 1, userId, url: 'pages/same.png' };
    await db.insert(files).values({ ...base, id: 'chat-copy', refType: 'message' });
    await db.insert(files).values({ ...base, id: 'page-copy', refType: 'document' });

    await bindReferencedFiles(db, {
      ref: { id: 'docs_1', type: 'document' },
      urls: ['https://bucket.example.com/pages/same.png?X-Amz-Signature=sig'],
      userId,
    });

    expect(await refOf('page-copy')).toEqual({ refId: 'docs_1' });
    expect(await refOf('chat-copy')).toEqual({ refId: null });
  });

  it("does not bind an agent's avatar to a page that shows it", async () => {
    await bindReferencedFiles(db, {
      ref: { id: 'docs_1', type: 'document' },
      urls: ['https://app.example.com/f/avatar'],
      userId,
    });

    expect(await refOf('avatar')).toEqual({ refId: null });
  });
});
