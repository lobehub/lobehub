import type { ChannelRunTopicSource } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeChannelRuns } from '@/business/server/channel-topic/describeRuns';

import { withChannelRuns } from './index';

vi.mock('@/business/server/channel-topic/describeRuns', () => ({ describeChannelRuns: vi.fn() }));

const context = { db: {} as never, userId: 'viewer', workspaceId: 'ws' };
const run: ChannelRunTopicSource = {
  channel: { id: 'chn', projectId: null, title: 'general' },
  preview: 'Fix it',
  requester: null,
  thread: null,
};
const row = (id: string, trigger: string | null) => ({
  historySummary: 'summary',
  id,
  metadata: { model: 'm' },
  trigger,
});

describe('withChannelRuns', () => {
  beforeEach(() => {
    vi.mocked(describeChannelRuns).mockReset();
  });

  it('returns a page without Channel runs as it is, with no extra read', async () => {
    const items = [row('own', null), row('bot', 'bot')];

    expect(await withChannelRuns(items, context)).toBe(items);
    expect(describeChannelRuns).not.toHaveBeenCalled();
  });

  it('describes the Channel runs and keeps the order and the other rows', async () => {
    vi.mocked(describeChannelRuns).mockResolvedValue(new Map([['run', run]]));
    const own = row('own', null);

    const items = await withChannelRuns([own, row('run', 'channel')], context);

    expect(describeChannelRuns).toHaveBeenCalledWith({
      db: context.db,
      topicIds: ['run'],
      viewer: { userId: 'viewer', workspaceId: 'ws' },
    });
    expect(items[0]).toBe(own);
    expect(items[1]).toEqual({ ...row('run', 'channel'), channelRun: run });
  });

  it("drops the summary and metadata of a guest's run and of one nothing describes", async () => {
    vi.mocked(describeChannelRuns).mockResolvedValue(
      new Map([['guest', { ...run, forGuest: true }]]),
    );

    const items = await withChannelRuns([row('guest', 'channel'), row('gone', 'channel')], context);

    expect(items).toEqual([
      expect.objectContaining({ historySummary: null, id: 'guest', metadata: null }),
      expect.objectContaining({ historySummary: null, id: 'gone', metadata: null }),
    ]);
  });
});
