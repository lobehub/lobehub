'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ImportFromMarketParams, ImportFromMarketState } from '../../../types';

export const ImportFromMarketInspector = memo<
  BuiltinInspectorProps<ImportFromMarketParams, ImportFromMarketState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const { t } = useTranslation('plugin');

  const identifier = args?.identifier || partialArgs?.identifier;
  const displayName = pluginState?.name || identifier;

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      error={!active && pluginState?.success === false && !result?.error}
      subject={displayName}
      title={t('builtins.builtin-skill-store.apiName.importFromMarket')}
    />
  );
});

ImportFromMarketInspector.displayName = 'ImportFromMarketInspector';
