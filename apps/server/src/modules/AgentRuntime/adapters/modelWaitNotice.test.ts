import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ModelWaitWatch, watchModelWait } from './modelWaitNotice';

const enough = 1_000_000;

/** The cases of `modelwait_test.go`, with the same times. */
describe('watchModelWait', () => {
  let begun: number;
  let told: string[];
  let size: number;
  let isDocument: boolean;
  let watch: ModelWaitWatch;

  const seconds = (at: number) => (at - begun) / 1000;
  const wait = (count: number) => vi.advanceTimersByTime(count * 1000);
  const says = (count: number) => {
    size += count;
    watch.wrote();
  };
  const repeat = (times: number, step: () => void) => {
    for (let i = 0; i < times; i++) step();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    begun = Date.now();
    told = [];
    size = 0;
    isDocument = false;
    watch = watchModelWait({
      isDocument: () => isDocument,
      onChange: ({ at, since, state }) => told.push(`${seconds(at)} ${state} ${seconds(since)}`),
      outputSize: () => size,
    });
  });

  afterEach(() => {
    watch.close();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  const cases: Record<string, [steps: () => void, want: string[]]> = {
    'not before two minutes': [() => wait(119), []],
    'no answer': [() => wait(299), ['120 first_chunk 0']],
    'an answer that comes late': [
      () => (wait(130), says(enough), wait(100)),
      ['120 first_chunk 0', '130 resumed 0'],
    ],
    'an answer that stops': [() => (wait(10), says(enough), wait(300)), ['130 stream_idle 10']],
    'it goes on and stops again': [
      () => (says(enough), wait(130), says(1), wait(120)),
      ['120 stream_idle 0', '130 resumed 0', '250 stream_idle 130'],
    ],
    'calls without arguments': [() => repeat(29, () => (wait(10), says(0))), []],
    'they are hardly any output': [() => repeat(31, () => (wait(10), says(0))), ['300 too_slow 0']],
    'a slow answer': [() => repeat(31, () => (says(5), wait(10))), ['300 too_slow 0']],
    'a slow answer that catches up': [
      () => (repeat(31, () => (says(5), wait(10))), says(1000), wait(100)),
      ['300 too_slow 0', '310 resumed 0'],
    ],
    'it falls behind again at once': [
      () => (
        repeat(31, () => (says(5), wait(10))),
        says(165),
        repeat(7, () => (wait(10), says(0)))
      ),
      ['300 too_slow 0', '310 resumed 0', '370 too_slow 0'],
    ],
    'it goes on within the same millisecond': [
      () => (wait(120), says(enough)),
      ['120 first_chunk 0', '120.001 resumed 0'],
    ],
    'silence says more than speed': [
      () => (says(5), wait(320), says(1)),
      ['120 stream_idle 0', '320 resumed 0'],
    ],
    // The silence before it brought the average down, which says nothing about the speed now.
    'a quick answer after a long silence': [
      () => (wait(640), repeat(50, () => (says(20), wait(1)))),
      ['120 first_chunk 0', '640 resumed 0'],
    ],
    'a short answer after a long silence': [
      () => (wait(640), says(20), wait(5), watch.close()),
      ['120 first_chunk 0', '640 resumed 0'],
    ],
    'a slow answer after a long silence': [
      () => (wait(640), repeat(70, () => (says(1), wait(1)))),
      ['120 first_chunk 0', '640 resumed 0', '700 too_slow 0'],
    ],
    'one document': [() => ((isDocument = true), wait(299)), []],
    'a document that takes long': [() => ((isDocument = true), wait(310)), ['300 too_slow 0']],
    'an image is enough': [() => (says(Infinity), repeat(50, () => (wait(100), says(0)))), []],
    'the request ends': [
      () => (wait(125), watch.close(), wait(3600)),
      ['120 first_chunk 0', '125 ended 0'],
    ],
    'it ends without a notice': [() => (wait(100), watch.close(), says(1), wait(3600)), []],
    'at the edge': [() => (says(299), repeat(300, () => (wait(1), says(1)))), []],
  };

  it.each(Object.entries(cases))('%s', (_, [steps, want]) => {
    steps();
    expect(told).toEqual(want);
  });

  it('does not set a timer for every piece', () => {
    says(enough);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    for (let i = 0; i < 10_000; i++) says(1);
    expect(timers).not.toHaveBeenCalled();
  });
});
