// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { files, knowledgeBaseFiles, knowledgeBases, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'file-kb-default-name-user';
const knowledgeBaseId = 'file-kb-default-name-kb';

type CreateParams = Parameters<FileModel['create']>[0];

const withoutName = (params: Omit<CreateParams, 'name'>) =>
  ({ ...params, name: undefined }) as unknown as CreateParams;

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId]));
  await serverDB.insert(users).values({ id: userId });
  await serverDB
    .insert(knowledgeBases)
    .values({ id: knowledgeBaseId, name: 'Residuals KB', userId });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(knowledgeBaseFiles).where(eq(knowledgeBaseFiles.userId, userId));
  await serverDB.delete(files).where(eq(files.userId, userId));
  await serverDB.delete(knowledgeBases).where(inArray(knowledgeBases.id, [knowledgeBaseId]));
  await serverDB.delete(users).where(inArray(users.id, [userId]));
});

describe('FileModel.create without a name in a knowledge base', () => {
  it('notes the knowledge base in the warning and links the file into it', async () => {
    const model = new FileModel(serverDB, userId);
    const { id } = await model.create(
      withoutName({
        fileType: 'text/plain',
        knowledgeBaseId,
        size: 1,
        url: 'files/a/kb-default.txt',
      }),
    );

    expect(console.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls[0]);
    expect(logged).toContain('yes');

    const links = await serverDB
      .select()
      .from(knowledgeBaseFiles)
      .where(eq(knowledgeBaseFiles.fileId, id));
    expect(links).toHaveLength(1);
  });
});
