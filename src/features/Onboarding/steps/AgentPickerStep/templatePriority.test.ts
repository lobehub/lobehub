import { describe, expect, it } from 'vitest';

import { type AgentTemplate, MarketplaceCategory } from '@/types/agentTemplate';

import { getTemplatesByCategoryPriority } from './templatePriority';

const fixture: AgentTemplate[] = [
  { category: MarketplaceCategory.PersonalLife, id: 'a', title: 'A' },
  { category: MarketplaceCategory.Engineering, id: 'b', title: 'B' },
  { category: MarketplaceCategory.ContentCreation, id: 'c', title: 'C' },
  { category: MarketplaceCategory.Engineering, id: 'd', title: 'D' },
];

describe('getTemplatesByCategoryPriority', () => {
  it('returns templates as-is when no hints are provided', () => {
    expect(getTemplatesByCategoryPriority(fixture, [])).toEqual(fixture);
  });

  it('moves hinted categories to the front in hint order while keeping all templates', () => {
    const result = getTemplatesByCategoryPriority(fixture, [
      MarketplaceCategory.Engineering,
      MarketplaceCategory.ContentCreation,
    ]);

    expect(result).toHaveLength(fixture.length);
    expect(result[0]?.category).toBe(MarketplaceCategory.Engineering);
    expect(result[1]?.category).toBe(MarketplaceCategory.Engineering);
    expect(result[2]?.category).toBe(MarketplaceCategory.ContentCreation);
    expect(result.some((t) => t.category === MarketplaceCategory.PersonalLife)).toBe(true);
  });
});
