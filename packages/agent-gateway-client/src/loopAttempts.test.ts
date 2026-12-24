import { describe, expect, it } from 'vitest';

import { LoopAttempts } from './loopAttempts';

const create = (replaying = false) => {
  const state = { replaying };
  return { attempts: new LoopAttempts(() => state.replaying), state };
};

describe('LoopAttempts', () => {
  it('goes to every request that starts, and never back', () => {
    const { attempts } = create();
    expect(attempts.start('a')).toBe(true);
    expect(attempts.start('b')).toBe(true);
    expect(attempts.isPast('a')).toBe(true);
    expect(attempts.isPast('unknown')).toBe(false);
    expect(attempts.start('a')).toBe(false);
    expect(attempts.see('a')).toBe(false);
    expect(attempts.start('b')).toBe(true);
    expect(attempts.current).toBe('b');
  });

  it('stays with the request of a snapshot while older ones are replayed', () => {
    const { attempts, state } = create(true);
    expect(attempts.see('c')).toBe(true);
    expect(attempts.start('a')).toBe(false);
    expect(attempts.start('b')).toBe(false);
    expect([attempts.isPast('a'), attempts.isPast('b'), attempts.isPast('c')]).toEqual([
      true,
      true,
      false,
    ]);
    expect(attempts.start('c')).toBe(true);
    // From here on the stream is ahead, even though it is still replayed.
    expect(attempts.start('d')).toBe(true);
    state.replaying = false;
    expect(attempts.see('c')).toBe(false);
    expect(attempts.current).toBe('d');
  });

  it('follows a later snapshot when the start of the shown request was not kept', () => {
    const { attempts } = create(true);
    attempts.see('b');
    expect(attempts.start('c')).toBe(false);
    expect(attempts.see('c')).toBe(true);
    expect(attempts.isPast('b')).toBe(true);
  });

  it('goes back when the stream catches up with a snapshot after the replay', () => {
    const { attempts } = create();
    attempts.see('b');
    expect(attempts.start('a')).toBe(true);
    expect(attempts.isPast('b')).toBe(true);
    expect(attempts.start('b')).toBe(true);
    expect(attempts.isPast('b')).toBe(false);
    expect(attempts.isPast('a')).toBe(true);
  });
});
