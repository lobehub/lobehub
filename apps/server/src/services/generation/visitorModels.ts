import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { loadModels } from '@lobechat/business-model-bank/model-config';
import { isAiModelVisible } from 'model-bank/aiModel';

import { getHiddenBuiltinModelsForUser } from '@/business/server/aiProvider';
import { filterHiddenBuiltinModels } from '@/utils/aiProvider';

export const loadVisitorGenerationModels = async (
  userId: string,
  type: 'image' | 'video',
  options?: { includeInvisible?: boolean },
) => {
  const [catalog, hidden] = await Promise.all([
    loadModels(),
    getHiddenBuiltinModelsForUser(userId),
  ]);
  if (!hidden) throw new Error('Generation models unavailable');
  return filterHiddenBuiltinModels(catalog, hidden).filter(
    (model) =>
      model.providerId === BRANDING_PROVIDER &&
      model.type === type &&
      model.enabled &&
      (options?.includeInvisible || isAiModelVisible(model)),
  );
};
