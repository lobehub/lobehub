import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';

/**
 * Maps `items` one at a time and lets the event loop run before each item after the first.
 *
 * Projecting a document runs the headless editor synchronously, and `withHeadlessEditorLock`
 * already runs one editor at a time. Mapping a whole list in one `Promise.all` chained those runs
 * through microtasks, so an agent with many long documents held the event loop for seconds and
 * stalled every other request on the server. With a turn between items, a stall lasts one item at
 * most; the total work is the same.
 */
export const mapInEventLoopTurns = async <T, R>(
  items: readonly T[],
  map: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = [];
  for (const [index, item] of items.entries()) {
    if (index > 0) await nextEventLoopTurn();
    results.push(await map(item));
  }
  return results;
};
