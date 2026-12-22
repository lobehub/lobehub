// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { files, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-owner-user';

const baseFile = {
  fileType: 'image/png',
  name: 'photo.png',
  size: 10,
  url: 'files/photo.png',
};

const stored = async (id: string) => serverDB.query.files.findFirst({ where: eq(files.id, id) });

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.insert(users).values({ id: userId });
});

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
