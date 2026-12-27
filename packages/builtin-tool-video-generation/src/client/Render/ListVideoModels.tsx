'use client';

import { ModelList } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListVideoModelsParams, ListVideoModelsState } from '../../types';
import { formatDuration } from '../utils/formatDuration';

export const ListVideoModelsRender = memo<
  BuiltinRenderProps<ListVideoModelsParams, ListVideoModelsState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  if (!pluginState) return null;

  return (
    <ModelList
      empty={t('builtins.builtin-video-generation.render.modelList.empty')}
      providers={pluginState.providers.map((provider) => ({
        ...provider,
        models: provider.models.map(({ avgLatencyMs, ...model }) => ({
          ...model,
          meta:
            typeof avgLatencyMs === 'number' &&
            t('builtins.builtin-video-generation.render.averageDuration', {
              duration: formatDuration(avgLatencyMs),
            }),
        })),
      }))}
    />
  );
});

ListVideoModelsRender.displayName = 'ListVideoModelsRender';

export default ListVideoModelsRender;
