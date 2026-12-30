import { describe, expect, it } from 'vitest';

import { bitrateProfile, limitBitrate, pacingFor, relayedCeiling } from '../bitrate';

describe('bitrateProfile', () => {
  it('lets the desktop reach 4K quality on the local network', () => {
    expect(bitrateProfile('display', 'lan')).toEqual({
      initial: 40_000_000,
      max: 100_000_000,
      min: 2_000_000,
    });
  });

  it('keeps the internet limits for any other or unknown path', () => {
    for (const link of ['direct', 'relay', undefined] as const) {
      expect(bitrateProfile('display', link).max).toBe(25_000_000);
      expect(bitrateProfile('simulator', link).max).toBe(12_000_000);
    }
  });

  it("uses the viewer's ceiling in place of the profile's, above or below it", () => {
    const profile = { initial: 12_000_000, max: 25_000_000, min: 1_000_000 };
    expect(limitBitrate(profile, undefined)).toEqual(profile);
    expect(limitBitrate(profile, 5_000_000)).toEqual({
      initial: 5_000_000,
      max: 5_000_000,
      min: 1_000_000,
    });
    expect(limitBitrate(profile, 50_000_000)).toEqual({ ...profile, max: 50_000_000 });
    expect(limitBitrate({ ...profile, min: 2_000_000 }, 1_500_000).min).toBe(1_500_000);
  });

  it('paces packets well above a ceiling the viewer raised', () => {
    expect(pacingFor('direct', 50_000_000)).toBeGreaterThan(100_000_000);
    expect(pacingFor('direct', 5_000_000)).toBe(pacingFor('direct'));
  });

  it('paces packets well above the highest bitrate of the path', () => {
    expect(pacingFor('lan')).toBeGreaterThan(2 * bitrateProfile('display', 'lan').max);
    expect(pacingFor('direct')).toBeGreaterThan(2 * bitrateProfile('display', 'direct').max);
  });
});

describe('relayedCeiling', () => {
  it("holds a relayed session to the plan's relay bitrate, under the viewer's own ceiling", () => {
    expect(relayedCeiling('relay', undefined, 8)).toBe(8_000_000);
    expect(relayedCeiling('relay', 5_000_000, 8)).toBe(5_000_000);
    expect(relayedCeiling('relay', 50_000_000, 8)).toBe(8_000_000);
  });

  it('leaves direct and LAN sessions, and plans without a relay limit, alone', () => {
    expect(relayedCeiling('direct', undefined, 8)).toBeUndefined();
    expect(relayedCeiling('lan', 50_000_000, 8)).toBe(50_000_000);
    expect(relayedCeiling('relay', 50_000_000, null)).toBe(50_000_000);
    expect(relayedCeiling('relay', undefined, undefined)).toBeUndefined();
  });
});
