// @vitest-environment node
import { AsyncTaskStatus, AsyncTaskType, FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { asyncTasks, files, generationBatches, generationTopics, users } from '../../schemas';
import { GenerationModel } from '../generation';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

const db = await getTestDB();
const userId = 'generation-video-user';

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('GenerationModel video downloads', () => {
  it.each([
    ['mp4', false],
    ['webm', false],
    ['webm', true],
  ] as const)(
    'retains the %s extension behind a proxy URL (visitor: %s)',
    async (extension, visitor) => {
      const model = new GenerationModel(db, userId);
      const fileId = 'video-file';
      const url = `videos/raw.${extension}`;
      const visitorShare = {
        agentId: 'agent',
        shareId: 'share',
        visitorUserId: userId,
        workspaceId: null,
      };
      const getFileAccessUrl = vi.fn(async () => `https://app.test/f/${fileId}`);
      const getVisitorFileAccessUrl = vi.fn((id: string) => `https://visitor.test/f/${id}`);
      Object.assign(model['fileService'], {
        getFileAccessUrl,
        getFullFileUrl: async (key: string) => `https://cdn.test/${key}`,
        getVisitorFileAccessUrl,
      });

      await db.insert(users).values({ id: userId });
      await db.insert(generationTopics).values({ id: 'video-topic', type: 'video', userId });
      await db.insert(generationBatches).values({
        generationTopicId: 'video-topic',
        id: 'video-batch',
        model: 'video-model',
        prompt: 'test video',
        provider: 'google',
        userId,
      });
      await db.insert(files).values({
        fileType: `video/${extension}`,
        id: fileId,
        name: `raw.${extension}`,
        size: 1,
        source: FileSource.VideoGeneration,
        url,
        userId,
      });
      const [task] = await db
        .insert(asyncTasks)
        .values({
          metadata: visitor ? { spendOrigin: { visitorShare } } : {},
          status: AsyncTaskStatus.Success,
          type: AsyncTaskType.VideoGeneration,
          userId,
        })
        .returning();
      const stored = await model.create({
        asset: { thumbnailUrl: 'video-cover.webp', type: 'video', url },
        asyncTaskId: task.id,
        fileId,
        generationBatchId: 'video-batch',
      });

      const result = await model.findByIdAndTransform(stored.id);

      expect(result?.asset).toMatchObject({
        fileExtension: extension,
        url: visitor ? `https://visitor.test/f/${fileId}` : `https://app.test/f/${fileId}`,
      });
      if (visitor) {
        expect(getVisitorFileAccessUrl).toHaveBeenCalledExactlyOnceWith(fileId);
        expect(getFileAccessUrl).not.toHaveBeenCalled();
      }
    },
  );
});
