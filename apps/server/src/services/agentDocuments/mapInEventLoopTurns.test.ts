import { describe, expect, it } from 'vitest';

import { mapInEventLoopTurns } from './mapInEventLoopTurns';

describe('mapInEventLoopTurns', () => {
  it('maps every item in order', async () => {
    await expect(mapInEventLoopTurns([1, 2, 3], async (n) => n * 2)).resolves.toEqual([2, 4, 6]);
  });

  it('lets queued work run between items', async () => {
    const events: string[] = [];
    const pending = mapInEventLoopTurns(['a', 'b', 'c'], async (item) => {
      events.push(item);
      return item;
    });
    setImmediate(() => events.push('other'));

    await pending;

    expect(events).toEqual(['a', 'other', 'b', 'c']);
  });

  it('maps an empty list without waiting', async () => {
    await expect(mapInEventLoopTurns([], async (item) => item)).resolves.toEqual([]);
  });
});
