import { describe, expect, it } from 'vitest';

import { createEventLoopStalls, type ProcessUsage, type StallClock } from './eventLoopStalls';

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

const MB = 1024 * 1024;

/** A process that had used 100 ms of CPU when the sample was scheduled, and `cpuMs` more after. */
const fakeUsage = (cpuMs: number): ProcessUsage => {
  let reads = 0;
  return {
    cpuMs: () => (reads++ ? 100 + cpuMs : 100),
    heap: () => ({ limit: 3072 * MB, used: 2900 * MB }),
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
      usage: { cpuMs: () => 0, heap: () => ({ limit: 3072 * MB, used: 900 * MB }) },
      warn: (message) => warnings.push(message),
    });
    stalls.start();
    advance(10);
    advance(1210);

    expect(warnings).toEqual([
      '[metrics] event loop blocked for 1200 ms (threshold 500 ms); in flight: ' +
        'POST /api/agent/[[...route]] 5000ms; cpu 0 ms, heap 900/3072 MB; agent phases: op_1#3 appendTrace 1200ms ended',
    ]);
    // From the previous sample on: the loop was blocked since about then.
    expect(windows).toEqual([10]);
    stalls.stop();
  });

  it('reports the CPU time used during the stall and the heap', () => {
    const { advance, clock } = fakeClock();
    const warnings: string[] = [];
    const stalls = createEventLoopStalls({
      clock,
      usage: fakeUsage(2400),
      warn: (message) => warnings.push(message),
    });
    stalls.start();
    advance(1010);

    expect(warnings).toEqual([
      '[metrics] event loop blocked for 1000 ms (threshold 500 ms); in flight: none; ' +
        'cpu 2400 ms, heap 2900/3072 MB',
    ]);
    stalls.stop();
  });

  it('leaves out the agent phases and the usage when reading them fails', () => {
    const { advance, clock } = fakeClock();
    const warnings: string[] = [];
    const stalls = createEventLoopStalls({
      agentPhases: () => {
        throw new Error('boom');
      },
      clock,
      usage: {
        cpuMs: () => 0,
        heap: () => {
          throw new Error('boom');
        },
      },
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
