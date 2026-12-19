import { describe, expect, it, vi } from 'vitest';

import { collectCatalog, maxCatalogPages } from './catalog';

describe('MCP catalog', () => {
  it('collects all pages in order before publishing', async () => {
    const fetch = vi.fn(async (cursor?: string) =>
      cursor ? { items: ['next'] } : { items: ['first'], nextCursor: 'cursor' },
    );
    await expect(collectCatalog(fetch)).resolves.toEqual(['first', 'next']);
    expect(fetch.mock.calls).toEqual([[undefined], ['cursor']]);
  });
  it('rejects repeated cursors, partial errors and unbounded catalogs', async () => {
    const repeat = vi.fn(async () => ({ items: ['item'], nextCursor: 'stuck' }));
    await expect(collectCatalog(repeat)).rejects.toThrow('cursor');
    expect(repeat).toHaveBeenCalledTimes(2);
    await expect(
      collectCatalog(async (cursor) => {
        if (cursor) throw new Error('connection failed');
        return { items: ['partial'], nextCursor: 'next' };
      }),
    ).rejects.toThrow('connection failed');
    let count = 0;
    await expect(
      collectCatalog(async () => ({ items: [], nextCursor: String(++count) })),
    ).rejects.toThrow('page limit');
    expect(count).toBe(maxCatalogPages);
    await expect(
      collectCatalog(async () => ({ items: ['x'.repeat(4 * 1024 * 1024)] })),
    ).rejects.toThrow('byte limit');
  });
});
