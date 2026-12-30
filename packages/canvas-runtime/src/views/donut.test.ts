import { describe, expect, it } from 'vitest';

import { showsDonutTotal } from './donut';

describe('showsDonutTotal', () => {
  it('hides the center total for shares of a whole', () => {
    expect(showsDonutTotal({ unit: '%' })).toBe(false);
    expect(showsDonutTotal({ 'value-format': 'percent' })).toBe(false);
    expect(showsDonutTotal({ unit: '元' })).toBe(true);
  });
});
