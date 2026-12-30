import { afterEach, describe, expect, it, vi } from 'vitest';

const { afterTopicsRetired, batchDelete } = vi.hoisted(() => ({
  afterTopicsRetired: vi.fn(),
  batchDelete: vi.fn(),
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { topic: { batchDelete: { mutate: batchDelete } } },
}));
vi.mock('@/services/ownedWorktree', () => ({ afterTopicsRetired }));

afterEach(() => vi.unstubAllGlobals());

describe('deleting topics', () => {
  it('succeeds in a browser that does not let the page tell other windows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    batchDelete.mockResolvedValue('deleted');
    vi.stubGlobal(
      'BroadcastChannel',
      vi.fn(function () {
        throw new DOMException('storage is blocked', 'SecurityError');
      }),
    );
    const { topicService } = await import('./index');

    await expect(topicService.batchRemoveTopics(['tpc'])).resolves.toBe('deleted');
    expect(afterTopicsRetired).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
