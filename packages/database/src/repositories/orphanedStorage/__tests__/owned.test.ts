// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  files,
  generationBatches,
  generations,
  generationTopics,
  globalFiles,
  meetings,
  messagePlugins,
  messages,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { OrphanedStorageRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'orphan-owned-user';
const otherUserId = 'orphan-owned-other';
const workspaceId = 'orphan-owned-ws';
const repo = new OrphanedStorageRepository(serverDB);

const longAgo = new Date('2026-01-01T00:00:00Z');
const createdBefore = new Date('2026-06-01T00:00:00Z');
const me = { userId };

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(workspaces);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Orphans',
    primaryOwnerId: userId,
    slug: 'orphan-owned-ws',
  });
});

afterEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(workspaces);
  await serverDB.delete(globalFiles);
});

const addFile = async (
  id: string,
  params: {
    createdAt?: Date;
    metadata?: Record<string, unknown>;
    owner?: string;
    size?: number;
    source?: FileSource;
    workspaceId?: string;
  } = {},
) => {
  await serverDB
    .insert(globalFiles)
    .values({
      creator: userId,
      fileType: 'image/png',
      hashId: `hash-${id}`,
      size: params.size ?? 100,
      url: `files/${id}.png`,
    })
    .onConflictDoNothing();
  await serverDB.insert(files).values({
    createdAt: params.createdAt ?? longAgo,
    fileHash: `hash-${id}`,
    fileType: 'image/png',
    id,
    metadata: params.metadata,
    name: `${id}.png`,
    size: params.size ?? 100,
    source: params.source,
    url: `files/${id}.png`,
    userId: params.owner ?? userId,
    workspaceId: params.workspaceId,
  });
};

const addGeneration = async (fileId: string | null) => {
  const [topic] = await serverDB.insert(generationTopics).values({ userId }).returning();
  const [batch] = await serverDB
    .insert(generationBatches)
    .values({ generationTopicId: topic.id, model: 'm', prompt: 'p', provider: 'p', userId })
    .returning();
  const [generation] = await serverDB
    .insert(generations)
    .values({ fileId, generationBatchId: batch.id, userId })
    .returning();
  return generation.id;
};

const remaining = async (ids: string[]) =>
  (await serverDB.select({ id: files.id }).from(files).where(inArray(files.id, ids)))
    .map((row) => row.id)
    .sort();

const listedIds = async (owner: { userId: string; workspaceId?: string } = me) =>
  (await repo.listOwned(owner, { createdBefore })).items.map((item) => item.id).sort();

describe('OrphanedStorageRepository owner scope', () => {
  it('lists only the caller’s own orphans in the active scope, largest first, with a summary', async () => {
    await addFile('mine-small', { size: 10, source: FileSource.ImageGeneration });
    await addFile('mine-large', { size: 900, source: FileSource.ToolResult });
    await addFile('mine-in-ws', { source: FileSource.ToolResult, workspaceId });
    await addFile('theirs', { owner: otherUserId, source: FileSource.ToolResult });
    await addFile('mine-library', {});
    await addFile('mine-recent', { createdAt: new Date(), source: FileSource.ToolResult });

    const personal = await repo.listOwned(me, { createdBefore });
    expect(personal.items.map((item) => [item.id, item.category])).toEqual([
      ['mine-small', 'generation'],
      ['mine-large', 'toolResult'],
    ]);
    expect(personal.summary).toEqual([
      { bytes: 10, category: 'generation', files: 1 },
      { bytes: 900, category: 'toolResult', files: 1 },
    ]);
    expect(personal.truncated).toBe(false);

    expect(await listedIds({ userId, workspaceId })).toEqual(['mine-in-ws']);
    expect(await listedIds({ userId: otherUserId })).toEqual(['theirs']);
  });

  it('keeps tool-result images a tool call still shows, checked in one batch', async () => {
    await addFile('tool-shown', { source: FileSource.ToolResult });
    await addFile('tool-shown-by-file-id', { source: FileSource.ToolResult });
    await addFile('tool-orphan', { source: FileSource.ToolResult });
    await serverDB.insert(messages).values({ content: 'r', id: 'msg-owned', role: 'tool', userId });
    await serverDB.insert(messagePlugins).values({
      apiName: 'Read',
      id: 'msg-owned',
      identifier: 'claude-code',
      state: {
        fileId: 'tool-shown-by-file-id',
        images: [{ fileId: 'tool-shown', mediaType: 'image/png', url: 'u' }],
      },
      toolCallId: 'call-owned',
      userId,
    });

    expect(await listedIds()).toEqual(['tool-orphan']);

    const result = await repo.deleteOwned(
      me,
      ['tool-shown', 'tool-shown-by-file-id', 'tool-orphan'],
      { createdBefore, removeGlobalFile: true },
    );
    expect(result.deleted.map((file) => file.id)).toEqual(['tool-orphan']);
    expect(result.released.map((file) => file.url)).toEqual(['files/tool-orphan.png']);
    expect(await remaining(['tool-shown', 'tool-shown-by-file-id'])).toEqual([
      'tool-shown',
      'tool-shown-by-file-id',
    ]);
  });

  it('keeps the layer files of a live generation and reclaims those of a deleted one', async () => {
    const liveId = await addGeneration(null);
    await addFile('layer-live', {
      metadata: { generationId: liveId, layerIndex: 0 },
      source: FileSource.ImageGeneration,
    });
    await addFile('layer-gone', {
      metadata: { generationId: 'gen_deleted', layerIndex: 0 },
      source: FileSource.ImageGeneration,
    });

    expect(await listedIds()).toEqual(['layer-gone']);
    const result = await repo.deleteOwned(me, ['layer-live', 'layer-gone'], {
      createdBefore,
      removeGlobalFile: true,
    });
    expect(result.deleted.map((file) => file.id)).toEqual(['layer-gone']);
    expect(await remaining(['layer-live'])).toEqual(['layer-live']);
  });

  it('reclaims meeting recordings no meeting points at', async () => {
    await addFile('meeting-attached', { source: FileSource.Meeting });
    await addFile('meeting-abandoned', { source: FileSource.Meeting });
    await serverDB.insert(meetings).values({
      audioFileId: 'meeting-attached',
      platform: 'web',
      realtimeProvider: 'cloud',
      refineProvider: 'cloud',
      title: 'Sync',
      userId,
    });

    const { items } = await repo.listOwned(me, { createdBefore });
    expect(items.map((item) => [item.id, item.category])).toEqual([
      ['meeting-abandoned', 'meeting'],
    ]);
  });

  it('deletes only the caller’s orphans: other users’ ids, live files and recent uploads are kept', async () => {
    await addFile('mine-orphan', { source: FileSource.ToolResult });
    await addFile('theirs-orphan', { owner: otherUserId, source: FileSource.ToolResult });
    await addFile('mine-library', {});
    await addFile('mine-recent', { createdAt: new Date(), source: FileSource.ToolResult });
    await addFile('mine-in-ws', { source: FileSource.ToolResult, workspaceId });

    const result = await repo.deleteOwned(
      me,
      ['mine-orphan', 'theirs-orphan', 'mine-library', 'mine-recent', 'mine-in-ws'],
      { createdBefore, removeGlobalFile: true },
    );

    expect(result.deleted.map((file) => file.id)).toEqual(['mine-orphan']);
    expect(await remaining(['theirs-orphan', 'mine-library', 'mine-recent', 'mine-in-ws'])).toEqual(
      ['mine-in-ws', 'mine-library', 'mine-recent', 'theirs-orphan'],
    );
  });

  it('keeps a file referenced after the list was read', async () => {
    await addFile('gen-late', { source: FileSource.ImageGeneration });
    expect(await listedIds()).toEqual(['gen-late']);

    await addGeneration('gen-late');
    const result = await repo.deleteOwned(me, ['gen-late'], {
      createdBefore,
      removeGlobalFile: true,
    });

    expect(result.deleted).toEqual([]);
    expect(await remaining(['gen-late'])).toEqual(['gen-late']);
  });
});
