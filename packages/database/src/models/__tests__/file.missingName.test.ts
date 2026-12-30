// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { files, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'file-missing-name-user';
const fileModel = new FileModel(serverDB, userId);

type CreateParams = Parameters<FileModel['create']>[0];

/** A caller that lost the display name, as an unvalidated tool argument does. */
const withoutName = (params: Omit<CreateParams, 'name'>) =>
  ({ ...params, name: undefined }) as unknown as CreateParams;

const nameOf = async (id: string) =>
  (await serverDB.query.files.findFirst({ where: eq(files.id, id) }))?.name;

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(files).where(eq(files.userId, userId));
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('FileModel.create without a name', () => {
  it('records the file under the name its metadata carries', async () => {
    const { id } = await fileModel.create(
      withoutName({
        fileType: 'text/csv',
        metadata: { filename: 'report.csv' },
        size: 1,
        url: 'files/a/report.csv',
      }),
    );

    expect(await nameOf(id)).toBe('report.csv');
  });

  it('falls back to a generic name with the extension of its type', async () => {
    const { id } = await fileModel.create(
      withoutName({ fileType: 'image/png', size: 1, url: 'files/a/0d4f' }),
    );

    expect(await nameOf(id)).toBe('image.png');
  });

  it('falls back to "file" when the type names no known extension', async () => {
    const { id } = await fileModel.create(
      withoutName({ fileType: 'application/octet-stream', size: 1, url: 'files/a/0d4f' }),
    );

    expect(await nameOf(id)).toBe('file');
  });

  it('warns with the file type and source only, never the url or metadata', async () => {
    await fileModel.create(
      withoutName({
        fileType: 'text/plain',
        metadata: { secret: 'user text' },
        size: 1,
        source: FileSource.ToolResult,
        url: 'files/private-name.txt',
      }),
    );

    expect(console.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls[0]);
    expect(logged).toContain('tool-result');
    expect(logged).not.toContain('private-name');
    expect(logged).not.toContain('user text');
  });

  it('keeps a name the caller gave, without warning', async () => {
    const { id } = await fileModel.create({
      fileType: 'text/plain',
      name: 'notes.txt',
      size: 1,
      url: 'files/a/notes.txt',
    });

    expect(await nameOf(id)).toBe('notes.txt');
    expect(console.warn).not.toHaveBeenCalled();
  });
});
