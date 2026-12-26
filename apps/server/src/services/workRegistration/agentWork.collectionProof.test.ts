// @vitest-environment node
import { ImageGenerationIdentifier } from '@lobechat/builtin-tool-image-generation';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  files,
  generationBatches,
  generations,
  generationTopics,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';

import { AgentWorkRunError, resolveAgentWorkCollectionItems } from './agentWork';

vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileAccessUrl = async (file: { id: string }) => `https://app.example.com/f/${file.id}`;
    getVisitorFileAccessUrl = (id: string) => `https://private.example.com/f/${id}`;
  },
}));

const db = await getTestDB();
const userId = 'collection-proof-user';
const visitorId = 'collection-proof-visitor';
const topicId = 'collection-proof-topic';
const otherTopicId = 'collection-proof-other-topic';
const fileId = 'file_exported';

/** A tool call message of `topic` with its plugin row. */
const toolCall = async (
  id: string,
  plugin: { apiName: string; identifier: string; state?: unknown },
  content: string,
  topic = topicId,
) => {
  await db.insert(messages).values({ content, id, role: 'tool', topicId: topic, userId });
  await db.insert(messagePlugins).values({ id, userId, ...plugin });
};

const exportCall = (id: string, state: unknown, topic?: string) =>
  toolCall(
    id,
    { apiName: 'exportFile', identifier: 'lobe-cloud-sandbox', state },
    `File exported successfully.\n\nDownload URL: https://app.example.com/f/${fileId}`,
    topic,
  );

const resolve = (options: { shareVisitor?: boolean; topicId?: string } = {}) =>
  resolveAgentWorkCollectionItems({
    db,
    items: [{ image: `https://app.example.com/f/${fileId}` }],
    shareVisitor: options.shareVisitor,
    topicId: 'topicId' in options ? options.topicId : topicId,
    userId,
  });

const expectNotFound = async (promise: Promise<unknown>) => {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AgentWorkRunError);
  expect((error as AgentWorkRunError).status).toBe(404);
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values([
    { id: topicId, userId },
    { id: otherTopicId, userId },
  ]);
  // The cloud sandbox stores its exports without a source.
  await db.insert(files).values({
    fileType: 'image/png',
    id: fileId,
    name: 'collection.png',
    size: 1024,
    url: 'files/collection.png',
    userId,
  });
});

afterEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId, visitorId]));
});

describe('visitor-owned collection images', () => {
  const resolveVisitor = (image: string, workspaceId?: string) =>
    resolveAgentWorkCollectionItems({
      db,
      items: [{ image }],
      shareVisitor: true,
      topicId,
      userId,
      visitorFileOwner: { userId: visitorId, workspaceId },
    });

  beforeEach(async () => {
    await db.insert(users).values({ id: visitorId });
    await db.update(files).set({ userId: visitorId }).where(eq(files.id, fileId));
  });

  it('requires both an export in this topic and a matching private storage key', async () => {
    await exportCall('msg_visitor_export', { fileId, success: true });
    await expectNotFound(resolveVisitor(fileId));
    await db
      .update(files)
      .set({ url: `visitor-exports/${topicId}/image.png` })
      .where(eq(files.id, fileId));
    await expect(resolveVisitor(fileId)).resolves.toMatchObject([{ fileId }]);
    await expectNotFound(resolveVisitor(fileId, 'another-space'));
  });

  it('requires a server-issued generation id from this topic rather than echoed file text', async () => {
    const generationId = 'gen_visitor';
    const [topic] = await db.insert(generationTopics).values({ userId: visitorId }).returning();
    const [batch] = await db
      .insert(generationBatches)
      .values({
        generationTopicId: topic.id,
        model: 'model',
        prompt: 'cover',
        provider: 'provider',
        userId: visitorId,
      })
      .returning();
    await db
      .insert(generations)
      .values({ fileId, generationBatchId: batch.id, id: generationId, userId: visitorId });
    const plugin = {
      apiName: 'generateImage',
      identifier: ImageGenerationIdentifier,
      state: { generations: [{ generationId }] },
    };
    await toolCall('msg_echo', { apiName: 'runCommand', identifier: 'lobe-cloud-sandbox' }, fileId);
    await toolCall('msg_another_generation', plugin, generationId, otherTopicId);
    await expectNotFound(resolveVisitor(fileId));
    await toolCall('msg_generation', plugin, generationId);
    await expect(resolveVisitor(generationId)).resolves.toMatchObject([
      { fileId, url: `https://private.example.com/f/${fileId}` },
    ]);
    await expectNotFound(resolveVisitor(generationId, 'another-space'));
  });
});

describe('resolveAgentWorkCollectionItems for an image without a source', () => {
  it('accepts the file a sandbox exportFile call of the run conversation produced', async () => {
    await exportCall('msg_export', { fileId, success: true });

    await expect(resolve()).resolves.toEqual([
      { fileId, mimeType: 'image/png', url: `https://app.example.com/f/${fileId}` },
    ]);
    // A share visitor's own conversation proves it the same way.
    await expect(resolve({ shareVisitor: true })).resolves.toHaveLength(1);
  });

  it('refuses it when only message text names it', async () => {
    // This tool's own refusal, and any tool echoing the link, name the id in
    // their text; neither produced the file.
    await toolCall(
      'msg_refusal',
      {
        apiName: 'createWork',
        identifier: 'builtin-work',
        state: { error: { code: 'not_found' } },
      },
      `Image ${fileId} not found`,
    );
    await toolCall(
      'msg_echo',
      { apiName: 'runCommand', identifier: 'lobe-cloud-sandbox', state: { success: true } },
      `Download URL: https://app.example.com/f/${fileId}`,
    );

    await expectNotFound(resolve());
    await expectNotFound(resolve({ shareVisitor: true }));
  });

  it('refuses an export of another conversation or a run without one', async () => {
    await exportCall('msg_export_elsewhere', { fileId, success: true }, otherTopicId);

    await expectNotFound(resolve());
    await expectNotFound(resolve({ topicId: undefined }));
  });
});
