import { describe, expect, it, vi } from 'vitest';

import { createResolveBatcher, type CustomEmoji } from './customEmoji';

const emoji = (id: string): CustomEmoji => ({ id, name: id, url: `https://cdn.test/${id}` });

describe('createResolveBatcher', () => {
  it('splits more ids than one call reads, and answers `null` for an unknown one', async () => {
    const resolveMany = vi.fn(async (ids: string[]) =>
      ids.filter((id) => id !== 'id-3').map((id) => emoji(id)),
    );
    const resolve = createResolveBatcher(resolveMany);

    const found = await Promise.all(Array.from({ length: 120 }, (_, i) => resolve(`id-${i}`)));

    expect(resolveMany.mock.calls.map(([ids]) => ids.length)).toEqual([100, 20]);
    expect(found[3]).toBeNull();
    expect(found[119]).toEqual(emoji('id-119'));
  });

  it('fails only the calls of the request that failed', async () => {
    const resolve = createResolveBatcher(async (ids) => {
      if (ids.includes('bad')) throw new Error('offline');
      return ids.map((id) => emoji(id));
    });

    await expect(resolve('bad')).rejects.toThrow('offline');
    await expect(resolve('good')).resolves.toEqual(emoji('good'));
  });
});
