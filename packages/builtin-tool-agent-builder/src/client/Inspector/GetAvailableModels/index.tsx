'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetAvailableModelsParams, GetAvailableModelsState } from '../../../types';

export const GetAvailableModelsInspector = memo<
  BuiltinInspectorProps<GetAvailableModelsParams, GetAvailableModelsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const providerId = args?.providerId || partialArgs?.providerId;

  // Calculate total model count from providers
  const modelInfo = useMemo(() => {
    if (!pluginState?.providers) return null;

    const allModels = pluginState.providers.flatMap((p) => p.models);
    const totalCount = allModels.length;

    if (totalCount === 0) return null;

    // Get first 2 model names for display
    const displayModels = allModels.slice(0, 2).map((m) => m.name || m.id);
    return { displayModels, totalCount };
  }, [pluginState?.providers]);

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={active ? providerId : modelInfo?.displayModels.join(', ')}
      title={t('builtins.builtin-agent-builder.apiName.getAvailableModels')}
      meta={
        !active &&
        modelInfo &&
        t('builtins.builtin-agent-builder.inspector.modelsCount', { count: modelInfo.totalCount })
      }
    />
  );
});

GetAvailableModelsInspector.displayName = 'GetAvailableModelsInspector';

export default GetAvailableModelsInspector;
