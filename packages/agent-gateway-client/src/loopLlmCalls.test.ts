import { describe, expect, it } from 'vitest';

import { LoopLlmCalls } from './loopLlmCalls';

const create = (replaying = false) => {
  const state = { replaying };
  return { calls: new LoopLlmCalls(() => state.replaying), state };
};

describe('LoopLlmCalls', () => {
  it('goes to every request that starts, and never back', () => {
    const { calls } = create();
    expect(calls.start('a')).toBe(true);
    expect(calls.start('b')).toBe(true);
    expect(calls.isPast('a')).toBe(true);
    expect(calls.isPast('unknown')).toBe(false);
    expect(calls.start('a')).toBe(false);
    expect(calls.see('a')).toBe(false);
    expect(calls.start('b')).toBe(true);
    expect(calls.current).toBe('b');
  });

  it('stays with the request of a snapshot while older ones are replayed', () => {
    const { calls, state } = create(true);
    expect(calls.see('c')).toBe(true);
    expect(calls.start('a')).toBe(false);
    expect(calls.start('b')).toBe(false);
    expect([calls.isPast('a'), calls.isPast('b'), calls.isPast('c')]).toEqual([true, true, false]);
    expect(calls.start('c')).toBe(true);
    // From here on the stream is ahead, even though it is still replayed.
    expect(calls.start('d')).toBe(true);
    state.replaying = false;
    expect(calls.see('c')).toBe(false);
    expect(calls.current).toBe('d');
  });

  it('follows a later snapshot when the start of the shown request was not kept', () => {
    const { calls } = create(true);
    calls.see('b');
    expect(calls.start('c')).toBe(false);
    expect(calls.see('c')).toBe(true);
    expect(calls.isPast('b')).toBe(true);
  });

  it('goes back when the stream catches up with a snapshot after the replay', () => {
    const { calls } = create();
    calls.see('b');
    expect(calls.start('a')).toBe(true);
    expect(calls.isPast('b')).toBe(true);
    expect(calls.start('b')).toBe(true);
    expect(calls.isPast('b')).toBe(false);
    expect(calls.isPast('a')).toBe(true);
  });
});
