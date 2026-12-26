import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CursorWatch } from '../cursorWatch';

const ARROW = { hash: 'arrow', height: 22, hotX: 12, hotY: 11, width: 23 };
const HAND = { hash: 'hand', height: 32, hotX: 12, hotY: 8, width: 32 };

const createReader = () => {
  const state = { shape: ARROW as typeof ARROW | typeof HAND | null };
  const read = vi.fn((knownHash?: string) => {
    if (!state.shape) return null;
    return state.shape.hash === knownHash
      ? { ...state.shape }
      : { ...state.shape, png: Buffer.from(state.shape.hash) };
  });
  return { read, state };
};

describe('CursorWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends a shape with its image the first time and only its id afterwards', async () => {
    const { read, state } = createReader();
    const send = vi.fn();
    const watch = new CursorWatch(read, send);
    watch.watch(1512);
    expect(send).toHaveBeenLastCalledWith({
      height: 22,
      hotX: 12,
      hotY: 11,
      id: 'arrow',
      png: Buffer.from('arrow').toString('base64'),
      sourceWidth: 1512,
      type: 'cursor',
      width: 23,
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(1);

    state.shape = HAND;
    await vi.advanceTimersByTimeAsync(50);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'hand', png: expect.any(String) }),
    );

    state.shape = ARROW;
    await vi.advanceTimersByTimeAsync(50);
    expect(send.mock.lastCall?.[0]).toMatchObject({ id: 'arrow' });
    expect(send.mock.lastCall?.[0].png).toBeUndefined();
    watch.stop();
  });

  it('repeats the current shape for a new source, whose size the viewer scales by', async () => {
    const { read } = createReader();
    const send = vi.fn();
    const watch = new CursorWatch(read, send);
    watch.watch(1512);
    watch.watch(800);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall?.[0]).toMatchObject({ id: 'arrow', sourceWidth: 800 });
    expect(send.mock.lastCall?.[0].png).toBeUndefined();
    watch.stop();
  });

  it('stops reading once stopped and sends nothing while no cursor can be read', async () => {
    const { read, state } = createReader();
    state.shape = null;
    const send = vi.fn();
    const watch = new CursorWatch(read, send);
    watch.watch(1512);
    await vi.advanceTimersByTimeAsync(200);
    expect(send).not.toHaveBeenCalled();

    watch.stop();
    const reads = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(read.mock.calls.length).toBe(reads);
  });
});
