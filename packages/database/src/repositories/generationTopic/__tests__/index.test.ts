// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  generationBatches,
  generations,
  generationTopics,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { GenerationModel } from '../../../models/generation';
import { GenerationTopicRepo } from '../index';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFileAccessUrl: vi.fn(), getFullFileUrl: vi.fn() };
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'generation-topic-repo-user';
const otherUserId = 'generation-topic-repo-other';
const workspaceId = 'generation-topic-repo-workspace';

const seed = async () => {
  await serverDB.insert(generationTopics).values([
    { id: 'mine', userId, visibility: 'public', workspaceId },
    { id: 'untouched', userId, visibility: 'public', workspaceId },
  ]);
  const batch = (id: string, generationTopicId: string) => ({
    generationTopicId,
    id,
    model: 'm',
    prompt: 'p',
    provider: 'p',
    userId,
    workspaceId,
  });
  await serverDB.insert(generationBatches).values([batch('b1', 'mine'), batch('b2', 'untouched')]);
  const gen = (id: string, generationBatchId: string) => ({
    generationBatchId,
    id,
    type: 'image' as const,
    userId,
    visibility: 'public' as const,
    workspaceId,
  });
  await serverDB.insert(generations).values([gen('g1', 'b1'), gen('g2', 'b1'), gen('g3', 'b2')]);
};

const visibilities = async () =>
  (await serverDB.select().from(generations).orderBy(generations.id)).map((r) => r.visibility);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Generation Topic Repo Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
  await seed();
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('GenerationTopicRepo.setVisibility', () => {
  it('flips the topic and carries the new visibility to its generations, and only those', async () => {
    const repo = new GenerationTopicRepo(serverDB, userId, workspaceId);

    const topic = await repo.setVisibility('mine', 'private');

    expect(topic?.visibility).toBe('private');
    expect(await visibilities()).toEqual(['private', 'private', 'public']);

    await repo.setVisibility('mine', 'public');
    expect(await visibilities()).toEqual(['public', 'public', 'public']);
  });

  it('leaves generations alone when the topic is not flipped (not the creator)', async () => {
    const result = await new GenerationTopicRepo(serverDB, otherUserId, workspaceId).setVisibility(
      'mine',
      'private',
    );

    expect(result).toBeUndefined();
    expect(await visibilities()).toEqual(['public', 'public', 'public']);
    const row = await serverDB.query.generationTopics.findFirst({
      where: eq(generationTopics.id, 'mine'),
    });
    expect(row?.visibility).toBe('public');
  });
});

describe('GenerationModel.syncVisibilityByTopic', () => {
  it("rewrites only the caller's own topic: another member's topic id is a no-op", async () => {
    await new GenerationModel(serverDB, otherUserId, workspaceId).syncVisibilityByTopic(
      'mine',
      'private',
    );
    expect(await visibilities()).toEqual(['public', 'public', 'public']);

    await new GenerationModel(serverDB, userId, workspaceId).syncVisibilityByTopic(
      'mine',
      'private',
    );
    expect(await visibilities()).toEqual(['private', 'private', 'public']);
  });

  it('does not reach a workspace topic from the personal space', async () => {
    await new GenerationModel(serverDB, userId).syncVisibilityByTopic('mine', 'private');
    expect(await visibilities()).toEqual(['public', 'public', 'public']);
  });
});
