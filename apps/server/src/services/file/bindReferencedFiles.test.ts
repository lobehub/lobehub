// @vitest-environment node
import { files, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { bindReferencedFiles } from './bindReferencedFiles';

const db: LobeChatDatabase = await getTestDB();
const userId = 'bind-referenced-files-user';

const ownerOf = async (id: string) =>
  db.query.files.findFirst({
    columns: { ownerId: true },
    where: eq(files.id, id),
  });

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  const base = { fileType: 'image/png', name: 'a.png', size: 1, userId };
  await db.insert(files).values([
    { ...base, id: 'pasted', ownerType: 'document', url: 'pages/pasted.png' },
    { ...base, id: 'dropped', ownerType: 'document', url: 'pages/dropped.png' },
    { ...base, id: 'avatar', metadata: { ownerKind: 'agent' }, ownerType: 'avatar', url: 'a.png' },
  ]);
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('bindReferencedFiles', () => {
  it('binds the files a page references by proxy URL or by storage URL', async () => {
    const bound = await bindReferencedFiles(db, {
      owner: { id: 'docs_1', type: 'document' },
      urls: [
        'https://app.example.com/f/pasted',
        'https://bucket.example.com/pages/dropped.png?X-Amz-Signature=sig',
      ],
      userId,
    });

    expect(bound.sort()).toEqual(['dropped', 'pasted']);
    expect(await ownerOf('pasted')).toEqual({ ownerId: 'docs_1' });
    expect(await ownerOf('dropped')).toEqual({ ownerId: 'docs_1' });
  });

  it("does not bind an agent's avatar to a page that shows it", async () => {
    await bindReferencedFiles(db, {
      owner: { id: 'docs_1', type: 'document' },
      urls: ['https://app.example.com/f/avatar'],
      userId,
    });

    expect(await ownerOf('avatar')).toEqual({ ownerId: null });
  });
});
