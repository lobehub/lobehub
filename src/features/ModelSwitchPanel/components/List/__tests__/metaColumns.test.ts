import { type AiModelForSelect, type Pricing } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { type ListItem } from '../../../types';
import { getRowPriceMultiplier, resolveMetaColumns } from '../metaColumns';

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isOfficialProvider: (id: string) => id === 'lobehub',
}));

const pricing = {
  currency: 'USD',
  units: [{ name: 'textInput', rate: 4, strategy: 'fixed', unit: 'millionTokens' }],
} as Pricing;

const singleItem = (provider: string): ListItem =>
  ({
    data: {
      model: { id: 'gemini-4-carbon', pricing } as AiModelForSelect,
      providers: [{ id: provider }],
    },
    type: 'model-item-single',
  }) as unknown as ListItem;

const resolvePricing = ({ pricing: p }: { pricing?: Pricing }) => p;
const resolveRating = () => undefined;

describe('getRowPriceMultiplier', () => {
  it('returns the credit multiplier for the official provider', () => {
    expect(getRowPriceMultiplier('lobehub', pricing)).toBe(4);
  });

  it('hides the multiplier for models on the user’s own provider', () => {
    expect(getRowPriceMultiplier('google', pricing)).toBeUndefined();
  });
});

describe('resolveMetaColumns', () => {
  it('drops the price column when only non-official providers are listed', () => {
    expect(resolveMetaColumns([singleItem('google')], resolvePricing, resolveRating).price).toBe(
      false,
    );
  });

  it('keeps the price column for official provider models', () => {
    expect(resolveMetaColumns([singleItem('lobehub')], resolvePricing, resolveRating).price).toBe(
      true,
    );
  });
});
