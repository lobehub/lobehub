/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { qualityPreference } from './qualityPreference';

describe('qualityPreference', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the choice per device', () => {
    qualityPreference('mac').write({ maxBitrate: 5_000_000, maxShortSide: 1080 });
    expect(qualityPreference('mac').read()).toEqual({ maxBitrate: 5_000_000, maxShortSide: 1080 });
    expect(qualityPreference('mini').read()).toEqual({});
  });

  it('leaves nothing behind once everything is automatic again', () => {
    const preference = qualityPreference('mac');
    preference.write({ maxShortSide: 720 });
    preference.write({ maxBitrate: undefined, maxShortSide: undefined });
    expect(localStorage).toHaveLength(0);
  });

  it('drops stored values the menu does not offer', () => {
    qualityPreference('mac').write({ maxShortSide: 720 });
    const key = localStorage.key(0)!;
    for (const [stored, kept] of [
      ['not json', {}],
      ['null', {}],
      ['{"maxShortSide":719,"maxBitrate":5000000}', { maxBitrate: 5_000_000 }],
      ['{"maxShortSide":"1080"}', {}],
    ] as const) {
      localStorage.setItem(key, stored);
      expect(qualityPreference('mac').read()).toEqual(kept);
    }
  });
});
