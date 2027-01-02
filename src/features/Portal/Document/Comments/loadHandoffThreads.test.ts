import { beforeEach, describe, expect, it, vi } from 'vitest';

import { documentCommentService } from '@/services/documentComment';

import { loadHandoffThreads } from './loadHandoffThreads';

vi.mock('@/services/documentComment', () => ({
  documentCommentService: { get: vi.fn(), listReplies: vi.fn() },
}));

const get = vi.mocked(documentCommentService.get);
const listReplies = vi.mocked(documentCommentService.listReplies);

describe('loadHandoffThreads', () => {
  beforeEach(() => vi.resetAllMocks());

  it('reads every page of the replies', async () => {
    get.mockResolvedValue({ id: 'root', replyCount: 51 } as never);
    listReplies
      .mockResolvedValueOnce({ items: [{ id: 'first' }], nextCursor: 'next' } as never)
      .mockResolvedValueOnce({ items: [{ id: 'last' }], nextCursor: null } as never);

    const [thread] = await loadHandoffThreads(['root']);

    expect(thread.replies.map(({ id }) => id)).toEqual(['first', 'last']);
    expect(listReplies.mock.lastCall![0].cursor).toBe('next');
  });

  it('leaves out a comment that is gone, but fails when one cannot be read', async () => {
    get.mockImplementation((async (id: string) => {
      if (id === 'gone') throw { data: { code: 'NOT_FOUND' } };
      if (id === 'down') throw new Error('Failed to fetch');
      return { id, replyCount: 0 };
    }) as never);

    expect(await loadHandoffThreads(['gone', 'root'])).toMatchObject([{ root: { id: 'root' } }]);
    await expect(loadHandoffThreads(['down'])).rejects.toThrow('Failed to fetch');
  });
});
