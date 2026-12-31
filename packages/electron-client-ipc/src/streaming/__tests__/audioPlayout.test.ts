import { describe, expect, it } from 'vitest';

import { AudioPlayout } from '../audioPlayout';

const CHUNK = 0.02;

describe('AudioPlayout', () => {
  it('starts 40 ms ahead and plays chunks back to back despite arrival jitter', () => {
    const playout = new AudioPlayout();
    expect(playout.place(1, CHUNK)).toBeCloseTo(1.04);
    // Arrivals 5 ms early or 15 ms late still land right after the previous chunk.
    expect(playout.place(1.015, CHUNK)).toBeCloseTo(1.06);
    expect(playout.place(1.055, CHUNK)).toBeCloseTo(1.08);
    expect(playout.place(1.06, CHUNK)).toBeCloseTo(1.1);
  });

  it('rebuffers 40 ms ahead after the queue ran dry', () => {
    const playout = new AudioPlayout();
    playout.place(1, CHUNK);
    // The next chunk comes 100 ms later, after 1.06 had already played out.
    expect(playout.place(1.1, CHUNK)).toBeCloseTo(1.14);
  });

  it('drops chunks once 200 ms are queued, and resumes when the queue has drained', () => {
    const playout = new AudioPlayout();
    const starts: Array<number | undefined> = [];
    // A burst of 12 chunks of 25 ms at one instant: 40 ms + 7 × 25 ms passes the 200 ms bound.
    for (let index = 0; index < 12; index++) starts.push(playout.place(1, 0.025));
    expect(starts.filter((start) => start !== undefined)).toHaveLength(7);
    expect(starts.slice(7).every((start) => start === undefined)).toBe(true);
    // 185 ms later the queue holds 30 ms again: the next chunk joins its end.
    expect(playout.place(1.185, 0.025)).toBeCloseTo(1.215);
  });

  it('starts afresh after a reset', () => {
    const playout = new AudioPlayout();
    playout.place(1, CHUNK);
    playout.place(1, CHUNK);
    playout.reset();
    expect(playout.place(1.01, CHUNK)).toBeCloseTo(1.05);
  });
});
