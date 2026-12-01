// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelHistoryService } from './ChannelHistoryService';
import { isAgentDirectChannelEnabled } from './featureGate';

const getFlags = vi.hoisted(() => vi.fn());
vi.mock('@/server/featureFlags', () => ({ getServerFeatureFlagsStateFromRuntimeConfig: getFlags }));

const readMessages = vi.hoisted(() => vi.fn());
const readMessage = vi.hoisted(() => vi.fn());
vi.mock('@/database/repositories/channel', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChannelHistoryRepository: vi.fn(function () {
    return { readMessage, readMessages };
  }),
}));

describe('the `channel` flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readMessages.mockResolvedValue({ cutoffSequence: 1, messages: [], nextBeforeSequence: null });
  });

  // Agents (`lobe-channel`, `lh channel`) keep working while the sidebar is hidden.
  it.each([false, undefined])('does not gate Agent history reads while it is %s', async (flag) => {
    getFlags.mockResolvedValue({ enableChannels: flag });
    const history = new ChannelHistoryService({} as any, 'user-1', 'op-1');

    await expect(history.readMessages({})).resolves.toMatchObject({ cutoffSequence: 1 });
    expect(readMessages).toHaveBeenCalled();
    expect(getFlags).not.toHaveBeenCalled();
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])('opens direct Channels for %s: %s', async (flag, expected) => {
    getFlags.mockResolvedValue({ enableChannels: flag });
    await expect(isAgentDirectChannelEnabled('user-1')).resolves.toBe(expected);
    expect(getFlags).toHaveBeenCalledWith('user-1');
  });
});
