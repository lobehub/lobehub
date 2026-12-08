// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { generationBatches, generations, generationTopics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { GenerationModel } from '../generation';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFileAccessUrl: vi.fn(), getFullFileUrl: vi.fn() };
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'generation-topic-fields-user';
const generationModel = new GenerationModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(generationTopics).values({ id: 'topic', type: 'video', userId });
  await serverDB.insert(generationBatches).values({
    generationTopicId: 'topic',
    id: 'batch',
    model: 'm',
    prompt: 'p',
    provider: 'p',
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('GenerationModel.create copies the topic fields', () => {
  it('fills type and visibility from the owning topic when the caller leaves them out', async () => {
    const result = await generationModel.create({ generationBatchId: 'batch' });

    expect(result.type).toBe('video');
    expect(result.visibility).toBe('public');
    const row = await serverDB.query.generations.findFirst({
      where: eq(generations.id, result.id),
    });
    expect(row).toMatchObject({ type: 'video', visibility: 'public' });
  });

  it('keeps an explicit type and visibility', async () => {
    const result = await generationModel.create({
      generationBatchId: 'batch',
      type: 'music',
      visibility: 'private',
    });

    expect(result.type).toBe('music');
    expect(result.visibility).toBe('private');
  });

  it('refuses a batch the caller cannot reach', async () => {
    await serverDB.insert(users).values({ id: 'stranger' });

    await expect(
      new GenerationModel(serverDB, 'stranger').create({ generationBatchId: 'batch' }),
    ).rejects.toThrow('Generation batch not found');
  });
});
