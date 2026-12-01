// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelService } from './ChannelService';

const { detail, findAccess, getFullFileUrl, readableChannelAttachments } = vi.hoisted(() => ({
  detail: vi.fn(),
  findAccess: vi.fn(),
  getFullFileUrl: vi.fn(),
  readableChannelAttachments: vi.fn(),
}));
vi.mock('@/database/repositories/channel', async (original) => ({
  ...(await original<object>()),
  ChannelRepository: class {
    detail = detail;
    findAccess = findAccess;
  },
}));
vi.mock('@/database/repositories/channel/attachmentRefresh', () => ({
  readableChannelAttachments,
}));
vi.mock('@/database/models/project', () => ({ ProjectModel: class {} }));
vi.mock('@/database/models/device', () => ({ DeviceModel: class {} }));
vi.mock('@/server/services/agent', () => ({ AgentService: class {} }));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = getFullFileUrl;
  },
}));
vi.mock('./ChannelCoordinator', () => ({ ChannelCoordinator: class {} }));
vi.mock('./notify', () => ({ notifyChannel: vi.fn() }));
vi.mock('./queue', () => ({ wakeChannel: vi.fn() }));

const DAY = 24 * 60 * 60;
const picture = { fileType: 'image/png', id: 'file_1', name: 'a.png', url: 'files/a.png' };

describe('Channel attachment URLs', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getFullFileUrl.mockImplementation(async (path: string, expiresIn: number) => {
      return `https://s3.example.com/${path}?X-Amz-Expires=${expiresIn}`;
    });
  });
  const service = () => new ChannelService({} as never, 'user_1', 'ws_1');

  it('signs the attachments a Channel shows for a day, not minutes', async () => {
    detail.mockResolvedValue({
      attachments: [picture],
      channel: { id: 'chn_1', metadata: {}, projectId: null, title: 'Team' },
    });

    const view = await service().detail('chn_1', undefined);

    expect(getFullFileUrl).toHaveBeenCalledWith('files/a.png', DAY);
    expect(view.attachments).toEqual([
      { ...picture, url: `https://s3.example.com/files/a.png?X-Amz-Expires=${DAY}` },
    ]);
  });

  it('re-signs requested attachments the caller can read, returning only id and URL', async () => {
    const access = { channel: { id: 'chn_1', isDeleted: false } };
    findAccess.mockResolvedValue(access);
    readableChannelAttachments.mockResolvedValue([picture]);

    await expect(
      service().refreshAttachmentUrls('chn_1', ['file_1', 'file_elsewhere']),
    ).resolves.toEqual([
      { id: 'file_1', url: `https://s3.example.com/files/a.png?X-Amz-Expires=${DAY}` },
    ]);
    expect(readableChannelAttachments).toHaveBeenCalledWith(expect.anything(), {
      access,
      channelId: 'chn_1',
      fileIds: ['file_1', 'file_elsewhere'],
      userId: 'user_1',
      workspaceId: 'ws_1',
    });
  });
});
