import { describe, expect, it } from 'vitest';

import type { UserStore } from '@/store/user';

import { WHATS_NEW_ITEMS } from './items';

const densityItem = WHATS_NEW_ITEMS.find((item) => item.slug === 'compact-density-default')!;
const withDensity = (interfaceDensity?: 'compact' | 'loose') =>
  ({ settings: { general: interfaceDensity ? { interfaceDensity } : {} } }) as unknown as UserStore;

describe('compact density announcement', () => {
  it('applies to users who never chose a density', () => {
    expect(densityItem.isRelevant(withDensity())).toBe(true);
  });

  it('skips users who already chose a density', () => {
    expect(densityItem.isRelevant(withDensity('loose'))).toBe(false);
    expect(densityItem.isRelevant(withDensity('compact'))).toBe(false);
  });
});
