'use client';

import { ModelList } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetAvailableModelsParams, GetAvailableModelsState } from '../../types';

const GetAvailableModels = memo<
  BuiltinRenderProps<GetAvailableModelsParams, GetAvailableModelsState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');

  return (
    <ModelList
      empty={t('builtins.builtin-agent-builder.inspector.noResults')}
      providers={(pluginState?.providers ?? []).map((provider) => ({
        ...provider,
        models: provider.models.map(({ abilities, description, id, name }) => ({
          description,
          displayName: name,
          id,
          tags: [
            abilities?.vision && t('builtins.builtin-agent-builder.render.models.vision'),
            abilities?.functionCall && t('toolResult.agent.plugins'),
            abilities?.reasoning && t('builtins.builtin-agent-builder.render.models.reasoning'),
          ].filter((tag): tag is string => !!tag),
        })),
      }))}
    />
  );
});

GetAvailableModels.displayName = 'GetAvailableModels';

export default GetAvailableModels;
