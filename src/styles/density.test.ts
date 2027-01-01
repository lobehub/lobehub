import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveEffectiveDensity } from './density';

describe('resolveEffectiveDensity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the stored density on desktop bundles', () => {
    vi.stubGlobal('__MOBILE__', false);
    expect(resolveEffectiveDensity('compact')).toBe('compact');
    expect(resolveEffectiveDensity('loose')).toBe('loose');
  });

  it('forces loose on the mobile bundle whatever the preference says', () => {
    vi.stubGlobal('__MOBILE__', true);
    expect(resolveEffectiveDensity('compact')).toBe('loose');
  });
});
