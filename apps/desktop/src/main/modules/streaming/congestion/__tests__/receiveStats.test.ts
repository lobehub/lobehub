import { describe, expect, it } from 'vitest';

import { ReceiveStats } from '../receiveStats';

// RTP video clock: 90 ticks per millisecond.
const ts = (ms: number) => ms * 90;

describe('ReceiveStats', () => {
  it('reports packets, bytes and loss for the interval, then starts over', () => {
    const stats = new ReceiveStats();
    stats.onPacket(1000);
    stats.onPacket(500);
    stats.addLost(1);
    expect(stats.report(100)).toMatchObject({
      intervalMs: 100,
      lost: 1,
      receivedBytes: 1500,
      receivedPackets: 2,
      t: 'rx',
    });
    expect(stats.report(200)).toMatchObject({ lost: 0, receivedBytes: 0, receivedPackets: 0 });
  });

  it('reports a positive delay gradient when frames arrive later and later', () => {
    const stats = new ReceiveStats();
    // Sender clock is offset by an arbitrary constant; only the change matters.
    for (let i = 0; i < 6; i++) stats.onFrame(ts(5_000_000 + i * 16), 100 + i * 16);
    expect(stats.report(200).delayGradientMs).toBe(0); // no previous interval yet
    for (let i = 0; i < 6; i++) stats.onFrame(ts(5_000_100 + i * 16), 200 + i * 16 + 10);
    expect(stats.report(300).delayGradientMs).toBeCloseTo(10, 5);
  });

  it('copes with the 32-bit RTP timestamp wrap', () => {
    const stats = new ReceiveStats();
    stats.onFrame(2 ** 32 - 900, 0);
    stats.report(100);
    stats.onFrame(900, 20); // 1800 ticks = 20 ms later on the sender
    expect(stats.report(200).delayGradientMs).toBeCloseTo(0, 5);
  });
});
