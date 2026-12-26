'use client';

import { ModelList } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListImageModelsParams, ListImageModelsState } from '../../types';

export const ListImageModelsRender = memo<
  BuiltinRenderProps<ListImageModelsParams, ListImageModelsState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  if (!pluginState) return null;

  return (
    <ModelList
      empty={t('builtins.lobe-image-generation.render.modelList.empty')}
      providers={pluginState.providers}
    />
  );
});

ListImageModelsRender.displayName = 'ListImageModelsRender';

export default ListImageModelsRender;
