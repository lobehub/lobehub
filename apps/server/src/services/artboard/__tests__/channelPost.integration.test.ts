// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { topics, users } from '@/database/schemas';

import type { ArtboardBlobStore } from '../files';
import { ArtboardService } from '../index';
import type { ArtboardSourceResolver } from '../sources';

const mocks = vi.hoisted(() => ({ postToChannelRun: vi.fn() }));
vi.mock('@/business/server/channel/runDelivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postToChannelRun: mocks.postToChannelRun,
}));

const userId = 'artboard-channel-post-user';
const topicId = 'tpc_artboard_channel_post';

const db: LobeChatDatabase = await getTestDB();

const sources: ArtboardSourceResolver = {
  imageBytes: async () => undefined,
  importPage: async () => undefined,
};
const fileStore: ArtboardBlobStore = {
  delete: async () => {},
  list: async () => [],
  presignWrite: async (key) => ({ url: `memory://${key}` }),
  read: async () => new Uint8Array(),
  write: async () => {},
};

const service = () =>
  new ArtboardService(db, userId, undefined, { context: { agentId: null }, fileStore, sources });

const create = async (context: { topicId?: string }) =>
  (await service().create({ title: '画板' }, context)).artboard;

beforeEach(async () => {
  mocks.postToChannelRun.mockReset();
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, title: '需求讨论', userId });
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('ArtboardService.postToChannel', () => {
  it('posts to the Channel where the board’s conversation runs', async () => {
    mocks.postToChannelRun.mockResolvedValue({ channelId: 'chn_1', threadId: 'cht_1' });
    const artboard = await create({ topicId });

    expect(
      await service().postToChannel(artboard.id, { content: '已提交选择', requestKey: 'rk_1' }),
    ).toEqual({ posted: true });
    expect(mocks.postToChannelRun).toHaveBeenCalledWith(db, {
      content: '已提交选择',
      requestKey: 'rk_1',
      scope: { userId, workspaceId: undefined },
      topicId,
    });
  });

  it('says it did not post when the conversation is not a Channel run', async () => {
    mocks.postToChannelRun.mockResolvedValue(undefined);
    const artboard = await create({ topicId });

    expect(
      await service().postToChannel(artboard.id, { content: '已提交选择', requestKey: 'rk_1' }),
    ).toEqual({ posted: false });
  });

  it('does not look for a Channel when the board has no conversation', async () => {
    const artboard = await create({});

    expect(
      await service().postToChannel(artboard.id, { content: '已提交选择', requestKey: 'rk_1' }),
    ).toEqual({ posted: false });
    expect(mocks.postToChannelRun).not.toHaveBeenCalled();
  });

  it('lets a failed Channel post fail instead of reporting it as not a Channel', async () => {
    mocks.postToChannelRun.mockRejectedValue(new Error('not a member'));
    const artboard = await create({ topicId });

    await expect(
      service().postToChannel(artboard.id, { content: '已提交选择', requestKey: 'rk_1' }),
    ).rejects.toThrow('not a member');
  });
});
