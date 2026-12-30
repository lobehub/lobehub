import type { HeterogeneousProviderConfig, HeteroSelectorCapability } from '@lobechat/types';
import { getHeteroSelectorCapability } from '@lobechat/types';

import type {
  ModelCapability,
  SelectorShape,
} from '@/features/ChatInput/ControlBar/HeteroModel/selectorView';

/**
 * Which default dimensions an Agent's settings show. Same capabilities as the
 * composer selector, except that API auth takes its model from the API binding
 * (the auth rows beside it), so the model is not offered here.
 */
export const resolveDefaultSelectionShape = (
  provider: HeterogeneousProviderConfig | undefined,
): SelectorShape => {
  const capability = getHeteroSelectorCapability(provider?.type);
  if (!provider || !capability) return { kind: 'none' };

  const scoped: HeteroSelectorCapability =
    provider.authMode === 'api' ? { ...capability, model: undefined } : capability;
  const { effort, mode, model, speed } = scoped;
  if (!effort && !mode && !model && !speed) return { kind: 'none' };

  if (model?.source === 'catalog' && !effort && !mode && !speed) {
    return { capability: { ...scoped, model } satisfies ModelCapability, kind: 'catalog' };
  }

  return { capability: scoped, kind: 'menu' };
};
