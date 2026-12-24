import { USD_TO_CNY } from '@lobechat/const/currency';
import { type Pricing } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { type ListItem } from './types';
import {
  formatPriceMultiplier,
  getInputPriceMultiplier,
  getListItemKey,
  getRevealScrollTop,
  resolveModelDisabledReason,
  resolvePanelHiddenPredicate,
} from './utils';

describe('getInputPriceMultiplier', () => {
  it('uses the USD input rate per 1M tokens as the multiplier', () => {
    const pricing = {
      units: [
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    expect(getInputPriceMultiplier(pricing)).toBe(3);
  });

  it('converts CNY pricing to USD', () => {
    const pricing = {
      currency: 'CNY',
      units: [
        { name: 'textInput', rate: USD_TO_CNY * 2, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    expect(getInputPriceMultiplier(pricing)).toBeCloseTo(2);
  });

  it('uses the first tier of tiered pricing', () => {
    const pricing = {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 1.25, upTo: 200_000 },
            { rate: 2.5, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    } as Pricing;

    expect(getInputPriceMultiplier(pricing)).toBe(1.25);
  });

  it('keeps free models at 0', () => {
    const pricing = {
      units: [{ name: 'textInput', rate: 0, strategy: 'fixed', unit: 'millionTokens' }],
    } as Pricing;

    expect(getInputPriceMultiplier(pricing)).toBe(0);
  });

  it('returns undefined without a text input price', () => {
    expect(getInputPriceMultiplier(undefined)).toBeUndefined();
    expect(
      getInputPriceMultiplier({
        units: [{ name: 'imageGeneration', rate: 0.04, strategy: 'fixed', unit: 'image' }],
      } as Pricing),
    ).toBeUndefined();
  });
});

describe('formatPriceMultiplier', () => {
  it.each([
    [0.004, '0.01'],
    [0.0125, '0.01'],
    [0.05, '0.05'],
    [0.0812, '0.08'],
    [0.3, '0.3'],
    [1, '1'],
    [1.25, '1.25'],
    [2.555, '2.56'],
    [15, '15'],
    [37.5, '38'],
  ])('formats %s as %s', (input, expected) => {
    expect(formatPriceMultiplier(input)).toBe(expected);
  });
});

describe('resolvePanelHiddenPredicate', () => {
  const isModelHidden = (modelId: string) => modelId === 'auto' || modelId === 'opus';

  it('keeps a hidden model listed when it has a disabled reason', () => {
    const isHidden = resolvePanelHiddenPredicate(isModelHidden, (modelId) =>
      modelId === 'opus' ? 'ask an admin' : undefined,
    )!;

    expect(isHidden('opus', 'lobehub')).toBe(false);
    expect(isHidden('auto', 'lobehub')).toBe(true);
    expect(isHidden('mini', 'lobehub')).toBe(false);
  });

  it('falls back to the guard predicate without disabled reasons', () => {
    expect(resolvePanelHiddenPredicate(isModelHidden)).toBe(isModelHidden);
    expect(resolvePanelHiddenPredicate(undefined, () => 'reason')).toBeUndefined();
  });
});

describe('resolveModelDisabledReason', () => {
  const getDisabledReason = (modelId: string) => (modelId === 'opus' ? 'ask an admin' : undefined);

  it('returns the business reason for a model the viewer cannot pick', () => {
    expect(resolveModelDisabledReason({ getDisabledReason }, 'opus', 'lobehub')).toBe(
      'ask an admin',
    );
    expect(resolveModelDisabledReason({ getDisabledReason }, 'mini', 'lobehub')).toBeUndefined();
    expect(resolveModelDisabledReason({}, 'opus', 'lobehub')).toBeUndefined();
  });

  it('lets a restricted model keep its upsell instead of being disabled', () => {
    expect(
      resolveModelDisabledReason(
        { getDisabledReason, isModelRestricted: () => true },
        'opus',
        'lobehub',
      ),
    ).toBeUndefined();
  });
});

describe('getListItemKey', () => {
  const provider = { id: 'higress', name: 'Higress' };
  const row = (id: string): ListItem => ({
    data: {
      displayName: 'GPT 3.5 Turbo',
      model: { abilities: {}, displayName: 'GPT 3.5 Turbo', id },
      providers: [provider],
    },
    type: 'model-item-single',
  });

  it('keys single-provider rows sharing a display name apart', () => {
    expect(getListItemKey(row('gpt-35-turbo'))).not.toBe(getListItemKey(row('gpt-35-turbo-16k')));
  });
});

describe('getRevealScrollTop', () => {
  const rail = { bottom: 400, top: 0 };

  it('keeps the offset when the item is already visible', () => {
    expect(getRevealScrollTop(rail, { bottom: 236, top: 200 }, 40)).toBe(40);
  });

  it('scrolls down just enough to show an item below the fold', () => {
    expect(getRevealScrollTop(rail, { bottom: 476, top: 440 }, 0)).toBe(76);
  });

  it('scrolls up just enough to show an item above the visible area', () => {
    expect(getRevealScrollTop(rail, { bottom: 16, top: -20 }, 120)).toBe(100);
  });
});
