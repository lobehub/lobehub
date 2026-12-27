import { describe, expect, it } from 'vitest';

import { createEventLoopStalls, type StallClock } from './eventLoopStalls';

const fakeClock = () => {
  let now = 0;
  let pending: (() => void) | undefined;
  const clock: StallClock = {
    clearTimeout: () => {
      pending = undefined;
    },
    now: () => now,
    setTimeout: (fn) => {
      pending = fn;
      return 1;
    },
  };
  return {
    clock,
    /** Lets `ms` pass, then fires the due sample. */
    advance(ms: number) {
      now += ms;
      const fn = pending;
      pending = undefined;
      fn?.();
    },
  };
};

describe('createEventLoopStalls agent phases', () => {
  it('appends the agent phases that overlapped the stall', () => {
    const { advance, clock } = fakeClock();
    const warnings: string[] = [];
    const windows: number[] = [];
    const stalls = createEventLoopStalls({
      agentPhases: (sinceMs) => {
        windows.push(sinceMs);
        return ['op_1#3 appendTrace 1200ms ended'];
      },
      clock,
      inFlight: () => ['POST /api/agent/[[...route]] 5000ms'],
      warn: (message) => warnings.push(message),
    });
    stalls.start();
    advance(10);
    advance(1210);

    expect(warnings).toEqual([
      '[metrics] event loop blocked for 1200 ms (threshold 500 ms); in flight: ' +
        'POST /api/agent/[[...route]] 5000ms; agent phases: op_1#3 appendTrace 1200ms ended',
    ]);
    // From the previous sample on: the loop was blocked since about then.
    expect(windows).toEqual([10]);
    stalls.stop();
  });

  it('leaves the line as before without agent phases, also when reading them fails', () => {
    const { advance, clock } = fakeClock();
    const warnings: string[] = [];
    const stalls = createEventLoopStalls({
      agentPhases: () => {
        throw new Error('boom');
      },
      clock,
      warn: (message) => warnings.push(message),
    });
    stalls.start();
    advance(700);

    expect(warnings).toEqual([
      '[metrics] event loop blocked for 690 ms (threshold 500 ms); in flight: none',
    ]);
    stalls.stop();
  });
});
