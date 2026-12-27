import { describe, expect, it } from 'vitest';

import { createPhaseTimer } from './phaseTimer';

const clock = (...ticks: number[]) => {
  let index = 0;
  return () => ticks[index++];
};

describe('createPhaseTimer', () => {
  it('records each phase and accumulates a repeated one', async () => {
    const timer = createPhaseTimer(clock(0, 10, 10, 15, 20, 50));

    await expect(timer.time('load', async () => 'state')).resolves.toBe('state');
    await timer.time('count', () => 1);
    await timer.time('load', async () => undefined);

    expect(timer.phases).toEqual({ count: 5, load: 40 });
    expect(timer.total()).toBe(45);
    expect(timer.format()).toBe('load=40ms count=5ms');
  });

  it('records a phase that throws', async () => {
    const timer = createPhaseTimer(clock(0, 7));

    await expect(
      timer.time('load', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(timer.phases).toEqual({ load: 7 });
  });

  it('stores prototype-named phases as ordinary keys', async () => {
    const timer = createPhaseTimer(clock(0, 3, 3, 5));

    await timer.time('__proto__', () => undefined);
    await timer.time('constructor', () => undefined);

    expect(Object.getPrototypeOf(timer.phases)).toBeNull();
    expect(timer.phases.__proto__).toBe(3);
    expect(timer.phases.constructor).toBe(2);
    expect(timer.total()).toBe(5);
    expect(timer.format()).toBe('__proto__=3ms constructor=2ms');
  });
});
