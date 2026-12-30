// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generationBatchRouter } from '../../../../../../apps/server/src/routers/lambda/generationBatch';
import { generationTopicRouter } from '../../../../../../apps/server/src/routers/lambda/generationTopic';
import { getTestDB } from '../../../core/getTestDB';
import { FileModel } from '../../../models/file';
import { GenerationModel } from '../../../models/generation';
import {
  files,
  generationBatches,
  generations,
  generationTopics,
  globalFiles,
  knowledgeBaseFiles,
  knowledgeBases,
  resourcePermissions,
  users,
  workspaces,
} from '../../../schemas';
import { GenerationDeletionRepo } from '../index';

const { deleteFiles } = vi.hoisted(() => ({ deleteFiles: vi.fn().mockResolvedValue(undefined) }));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/server/services/generation', () => ({ GenerationService: vi.fn() }));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { deleteFiles, getFullFileUrl: (url: string) => url };
  }),
}));

const db = await getTestDB();
const ownerId = 'generation-delete-owner';
const memberId = 'generation-delete-member';
const curatorId = 'generation-delete-curator';
const workspaceId = 'generation-delete-workspace';
const otherWorkspaceId = 'generation-delete-other-workspace';

beforeEach(async () => {
  vi.clearAllMocks();
  await db.delete(users);
  await db.delete(globalFiles);
  await db.insert(users).values([{ id: ownerId }, { id: memberId }, { id: curatorId }]);
  await db.insert(workspaces).values(
    [workspaceId, otherWorkspaceId].map((id) => ({
      id,
      name: id,
      primaryOwnerId: curatorId,
      slug: id,
    })),
  );
});

afterEach(async () => {
  await db.delete(users);
  await db.delete(globalFiles);
});

const seed = async (visibility: 'private' | 'public' = 'public') => {
  const [topic] = await db
    .insert(generationTopics)
    .values({
      title: 'Shared topic',
      userId: ownerId,
      visibility,
      workspaceId,
    })
    .returning();
  const [batch] = await db
    .insert(generationBatches)
    .values({
      generationTopicId: topic.id,
      model: 'model',
      prompt: 'prompt',
      provider: 'provider',
      userId: memberId,
      workspaceId,
    })
    .returning();
  const [generation] = await db
    .insert(generations)
    .values({
      generationBatchId: batch.id,
      userId: memberId,
      workspaceId,
    })
    .returning();
  const url = `generations/${generation.id}.png`;
  const created = await new GenerationModel(db, memberId, workspaceId).createAssetAndFile(
    generation.id,
    { height: 1, thumbnailUrl: `${url}.thumb`, type: 'image', url, width: 1 },
    { fileHash: generation.id, fileType: 'image/png', name: 'generated.png', size: 1000, url },
  );
  return { batch, fileId: created!.file.id, generation, topic, url };
};

describe.each(['batch', 'topic'] as const)('workspace %s deletion', (kind) => {
  const remove = (repo: GenerationDeletionRepo, item: Awaited<ReturnType<typeof seed>>) =>
    kind === 'batch' ? repo.deleteBatch(item.batch.id) : repo.deleteTopic(item.topic.id);

  it('releases unreferenced contributor files from workspace usage', async () => {
    const item = await seed();
    const fileModel = new FileModel(db, ownerId, workspaceId);
    expect(await fileModel.countUsage()).toBe(1000);

    const result = await remove(new GenerationDeletionRepo(db, ownerId, workspaceId), item);

    expect(await fileModel.countUsage()).toBe(0);
    expect(result?.filesToDelete).toContain(item.url);
    expect(await db.select().from(files)).toHaveLength(0);
  });

  it.each(['member', 'admin'] as const)(
    "rejects another creator's deletion as %s",
    async (role) => {
      const item = await seed();
      const ctx = {
        userId: kind === 'batch' ? ownerId : memberId,
        workspaceId,
        workspaceRole: role,
      };
      const operation =
        kind === 'batch'
          ? generationBatchRouter
              .createCaller(ctx)
              .deleteGenerationBatch({ batchId: item.batch.id })
          : generationTopicRouter.createCaller(ctx).deleteTopic({ id: item.topic.id });

      await expect(operation).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await db.select().from(files)).toHaveLength(1);
      expect(await db.select().from(generations)).toHaveLength(1);
      expect(deleteFiles).not.toHaveBeenCalled();
    },
  );

  it("lets a workspace owner delete another creator's public aggregate", async () => {
    const item = await seed();
    const ctx = { userId: curatorId, workspaceId, workspaceRole: 'owner' };
    const result =
      kind === 'batch'
        ? await generationBatchRouter
            .createCaller(ctx)
            .deleteGenerationBatch({ batchId: item.batch.id })
        : await generationTopicRouter.createCaller(ctx).deleteTopic({ id: item.topic.id });

    expect(result?.id).toBe(kind === 'batch' ? item.batch.id : item.topic.id);
    expect(await db.select().from(files)).toHaveLength(0);
    expect(deleteFiles.mock.calls.flatMap(([keys]) => keys)).toContain(item.url);
  });

  it('preserves a contributor file and its restricted-library membership', async () => {
    const item = await seed();
    const [library] = await db
      .insert(knowledgeBases)
      .values({
        name: 'Restricted library',
        userId: curatorId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    await db.insert(resourcePermissions).values({
      accessLevel: 'use',
      resourceId: library.id,
      resourceType: 'knowledgeBase',
      workspaceId,
    });
    await db.insert(knowledgeBaseFiles).values({
      fileId: item.fileId,
      knowledgeBaseId: library.id,
      userId: ownerId,
      workspaceId,
    });
    // The contributor can delete their batch, while the topic creator can delete the topic.
    const callerId = kind === 'batch' ? memberId : ownerId;

    const ctx = { userId: callerId, workspaceId, workspaceRole: 'member' };
    const result =
      kind === 'batch'
        ? await generationBatchRouter
            .createCaller(ctx)
            .deleteGenerationBatch({ batchId: item.batch.id })
        : await generationTopicRouter.createCaller(ctx).deleteTopic({ id: item.topic.id });

    expect(result?.id).toBe(kind === 'batch' ? item.batch.id : item.topic.id);
    expect(await db.select().from(generations)).toHaveLength(0);
    expect(await db.select().from(files).where(eq(files.id, item.fileId))).toHaveLength(1);
    expect(await db.select().from(knowledgeBaseFiles)).toHaveLength(1);
    expect(await new FileModel(db, memberId, workspaceId).countUsage()).toBe(1000);
    expect(deleteFiles.mock.calls.flatMap(([keys]) => keys)).not.toContain(item.url);
  });

  it.each([undefined, otherWorkspaceId])(
    'cannot delete from a different scope (%s)',
    async (scope) => {
      const item = await seed();

      const result = await remove(new GenerationDeletionRepo(db, ownerId, scope), item);

      expect(result).toBeUndefined();
      expect(await db.select().from(files)).toHaveLength(1);
      expect(await db.select().from(generations)).toHaveLength(1);
    },
  );

  it('keeps storage shared with a different workspace', async () => {
    const item = await seed();
    await new FileModel(db, curatorId, otherWorkspaceId).create({
      fileHash: item.generation.id,
      fileType: 'image/png',
      name: 'shared.png',
      size: 1000,
      url: item.url,
      visibility: 'public',
    });

    const result = await remove(new GenerationDeletionRepo(db, ownerId, workspaceId), item);

    expect(await new FileModel(db, ownerId, workspaceId).countUsage()).toBe(0);
    expect(await new FileModel(db, curatorId, otherWorkspaceId).countUsage()).toBe(1000);
    expect(result?.filesToDelete).not.toContain(item.url);
    expect(await db.select().from(globalFiles)).toHaveLength(1);
  });

  it("cannot delete another member's private topic or its batch", async () => {
    const [topic] = await db
      .insert(generationTopics)
      .values({
        title: 'Private topic',
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      })
      .returning();
    const [batch] = await db
      .insert(generationBatches)
      .values({
        generationTopicId: topic.id,
        model: 'model',
        prompt: 'private',
        provider: 'provider',
        userId: ownerId,
        workspaceId,
      })
      .returning();
    const repo = new GenerationDeletionRepo(db, memberId, workspaceId);

    expect(
      await (kind === 'batch' ? repo.deleteBatch(batch.id) : repo.deleteTopic(topic.id)),
    ).toBeUndefined();
    expect(await db.select().from(generationTopics)).toHaveLength(1);
    expect(await db.select().from(generationBatches)).toHaveLength(1);
  });
});
