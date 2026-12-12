import { USD_TO_CNY } from '@lobechat/const/currency';
import { getTextInputUnitRate } from '@lobechat/utils';
import { type Pricing } from 'model-bank';

import { type ListItem } from './types';

export const menuKey = (provider: string, model: string) => `${provider}-${model}`;

type ModelPredicate = (modelId: string, providerId: string) => boolean;

/**
 * Why a listed model cannot be picked from a provider, or `undefined` when it can. A
 * restricted model keeps its upsell, so only an otherwise unrestricted one is disabled.
 */
export const resolveModelDisabledReason = (
  {
    getDisabledReason,
    isModelRestricted,
  }: {
    getDisabledReason?: (modelId: string, providerId: string) => string | undefined;
    isModelRestricted?: ModelPredicate;
  },
  modelId: string,
  providerId: string,
): string | undefined =>
  isModelRestricted?.(modelId, providerId) ? undefined : getDisabledReason?.(modelId, providerId);

/**
 * The switch panel's hide predicate: the business guard's `isModelHidden`, except that a
 * model with a disabled reason stays listed (dimmed) so the viewer learns why it is out of
 * reach. Other pickers keep hiding it.
 */
export const resolvePanelHiddenPredicate = (
  isModelHidden?: ModelPredicate,
  getModelDisabledReason?: (modelId: string, providerId: string) => string | undefined,
): ModelPredicate | undefined =>
  isModelHidden && getModelDisabledReason
    ? (modelId, providerId) =>
        isModelHidden(modelId, providerId) && !getModelDisabledReason(modelId, providerId)
    : isModelHidden;

export const getListItemKey = (item: ListItem): string => {
  switch (item.type) {
    // One provider can list distinct models under the same display name (e.g. Higress's
    // `gpt-35-turbo` and `gpt-35-turbo-16k`), so a single-provider row keys by its model id.
    case 'model-item-single': {
      return menuKey(item.data.providers[0].id, item.data.model.id);
    }
    // A merged row stands for every model sharing its display name.
    case 'model-item-multiple': {
      return item.data.displayName;
    }
    case 'featured-model-item': {
      return menuKey(item.provider.id, item.model.id);
    }
    case 'no-provider': {
      return 'no-provider';
    }
  }
};

interface VerticalEdges {
  bottom: number;
  top: number;
}

/**
 * Scroll offset that brings `item` fully inside the scroll `container`, or the current offset when
 * it is already visible. Edges are viewport coordinates, as `getBoundingClientRect` returns them.
 */
export const getRevealScrollTop = (
  container: VerticalEdges,
  item: VerticalEdges,
  scrollTop: number,
): number => {
  if (item.top < container.top) return scrollTop - (container.top - item.top);
  if (item.bottom > container.bottom) return scrollTop + (item.bottom - container.bottom);
  return scrollTop;
};

/**
 * Input price relative to the $1 / 1M input tokens baseline, so the model list
 * can compare cost at a glance. Tiered pricing uses its first (cheapest) tier.
 * Returns `undefined` when the model has no text input price.
 */
export const getInputPriceMultiplier = (pricing?: Pricing): number | undefined => {
  const rate = getTextInputUnitRate(pricing);
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) return undefined;

  return pricing?.currency === 'CNY' ? rate / USD_TO_CNY : rate;
};

/**
 * 0.0812 → "0.08", 0.3 → "0.3", 1.25 → "1.25", 15 → "15".
 *
 * At most two decimals so the value fits the fixed-width price column; a third
 * digit ("0.081x") wraps onto a second line. Prices that round to zero show
 * "0.01" so a paid model never reads as free.
 */
export const formatPriceMultiplier = (multiplier: number): string => {
  if (multiplier >= 10) return String(Math.round(multiplier));
  if (multiplier > 0 && multiplier < 0.01) return '0.01';

  return String(Number(multiplier.toFixed(2)));
};
