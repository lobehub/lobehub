import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createChannelRefreshQueue } from './refreshQueue';

const refreshers = { refreshDetail: vi.fn(async () => {}), refreshList: vi.fn(async () => {}) };
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createChannelRefreshQueue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Regression: one `channel_changed` reached the sidebar, the main conversation and the
  // thread panel, and each refreshed the list itself: three list reads per notify.
  it('merges the refreshes every subscriber asks for in the same tick', async () => {
    const queue = createChannelRefreshQueue(() => refreshers);
    const main = { channelId: 'channel', threadId: null };
    const thread = { channelId: 'channel', threadId: 'thread' };
    queue();
    queue(main);
    queue({ ...main, before: undefined });
    queue(thread);
    await flush();

    expect(refreshers.refreshList).toHaveBeenCalledTimes(1);
    expect(refreshers.refreshDetail.mock.calls).toEqual([[main], [thread]]);
  });

  it('refreshes again for an event in a later tick', async () => {
    const queue = createChannelRefreshQueue(() => refreshers);
    queue();
    await flush();
    queue();
    await flush();

    expect(refreshers.refreshList).toHaveBeenCalledTimes(2);
  });

  it('does not throw when a refresh fails', async () => {
    const queue = createChannelRefreshQueue(() => ({
      refreshDetail: vi.fn(async () => {}),
      refreshList: vi.fn(async () => {
        throw new Error('offline');
      }),
    }));
    queue();
    await expect(flush()).resolves.toBeUndefined();
  });
});
