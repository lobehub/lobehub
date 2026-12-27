import { describe, expect, it } from 'vitest';

import { getMoveItems } from './getMoveItems';

describe('getMoveItems', () => {
  it('is empty while `items` has not streamed in yet', () => {
    expect(getMoveItems({})).toEqual({ items: [], paths: [] });
  });

  it('is empty when args are missing entirely', () => {
    expect(getMoveItems(undefined)).toEqual({ items: [], paths: [] });
  });

  it('collects both paths of every item, skipping a partially streamed one', () => {
    const items = [{ newPath: '/b.txt', oldPath: '/a.txt' }, null];

    expect(getMoveItems({ items } as any)).toEqual({
      items: [items[0]],
      paths: ['/a.txt', '/b.txt'],
    });
  });
});
