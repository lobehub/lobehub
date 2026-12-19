import { describe, expect, it } from 'vitest';

import { bitrateProfile, pacingFor } from '../bitrate';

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

  it('paces packets well above the highest bitrate of the path', () => {
    expect(pacingFor('lan')).toBeGreaterThan(2 * bitrateProfile('display', 'lan').max);
    expect(pacingFor('direct')).toBeGreaterThan(2 * bitrateProfile('display', 'direct').max);
  });
});
