import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshChannelListIfEnabled } from './refreshIfEnabled';

const mocks = vi.hoisted(() => ({ refreshList: vi.fn() }));

vi.mock('@/store/channel', () => ({ channelActions: { refreshList: mocks.refreshList } }));

describe('refreshChannelListIfEnabled', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Anyone can turn the Channels sidebar on, so the list refreshes regardless of the flag.
  it('refetches the Channel list', async () => {
    mocks.refreshList.mockResolvedValue(undefined);
    refreshChannelListIfEnabled();
    await waitFor(() => expect(mocks.refreshList).toHaveBeenCalledTimes(1));
  });

  it('logs a failed refetch instead of throwing into the caller', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.refreshList.mockRejectedValue(new Error('offline'));
    expect(() => refreshChannelListIfEnabled()).not.toThrow();
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.any(String), expect.any(Error)));
    error.mockRestore();
  });
});
