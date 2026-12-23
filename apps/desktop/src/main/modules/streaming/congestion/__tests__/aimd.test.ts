import { describe, expect, it } from 'vitest';

import { AimdController } from '../aimd';

const clean = { delayGradientMs: 0, intervalMs: 100, lost: 0, receivedPackets: 100 };

describe('AimdController', () => {
  it('climbs about 5% per second on a clean link and stops at the ceiling', () => {
    const controller = new AimdController({ initial: 8_000_000, max: 9_000_000, min: 1_000_000 });
    let bitrate = 0;
    for (let t = 100; t <= 1000; t += 100) bitrate = controller.update(clean, t);
    expect(bitrate).toBeGreaterThan(8_350_000);
    expect(bitrate).toBeLessThan(8_450_000);
    for (let t = 1100; t <= 20_000; t += 100) bitrate = controller.update(clean, t);
    expect(bitrate).toBe(9_000_000);
  });

  it('cuts by 15% when loss passes 5%, then holds off further cuts briefly', () => {
    const controller = new AimdController({ initial: 8_000_000, max: 20_000_000, min: 1_000_000 });
    const lossy = { ...clean, lost: 10, receivedPackets: 90 };
    expect(controller.update(lossy, 100)).toBe(6_800_000);
    // Reports already in flight describe the same congestion; one cut answers them.
    expect(controller.update(lossy, 200)).toBe(6_800_000);
    expect(controller.update(lossy, 500)).toBe(5_780_000);
  });

  it('cuts when queueing delay keeps rising, not on a single blip', () => {
    const controller = new AimdController({ initial: 8_000_000, max: 20_000_000, min: 1_000_000 });
    const rising = { ...clean, delayGradientMs: 8 };
    expect(controller.update(rising, 100)).toBeGreaterThanOrEqual(8_000_000);
    expect(controller.update(rising, 200)).toBe(6_800_000);
  });

  it('drops to a lower ceiling at once and climbs no further', () => {
    const controller = new AimdController({
      initial: 40_000_000,
      max: 100_000_000,
      min: 2_000_000,
    });
    controller.setLimits({ initial: 5_000_000, max: 5_000_000, min: 2_000_000 });
    expect(controller.current).toBe(5_000_000);
    expect(controller.update(clean, 100)).toBe(5_000_000);
  });

  it('starts over when the ceiling, not the network, held the rate back', () => {
    const controller = new AimdController({ initial: 2_000_000, max: 2_000_000, min: 1_000_000 });
    controller.setLimits({ initial: 12_000_000, max: 25_000_000, min: 1_000_000 });
    expect(controller.current).toBe(12_000_000);
  });

  it('keeps a rate the network brought down when the ceiling is raised', () => {
    const controller = new AimdController({ initial: 8_000_000, max: 10_000_000, min: 1_000_000 });
    controller.update({ ...clean, lost: 10, receivedPackets: 90 }, 100);
    controller.setLimits({ initial: 12_000_000, max: 25_000_000, min: 1_000_000 });
    expect(controller.current).toBe(6_800_000);
  });

  it('never goes below the floor', () => {
    const controller = new AimdController({ initial: 1_200_000, max: 20_000_000, min: 1_000_000 });
    let bitrate = 0;
    for (let t = 100; t <= 5000; t += 100)
      bitrate = controller.update({ ...clean, lost: 50, receivedPackets: 50 }, t);
    expect(bitrate).toBe(1_000_000);
  });
});
