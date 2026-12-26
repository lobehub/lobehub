'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchMarketToolsParams, SearchMarketToolsState } from '../../../types';

export const SearchMarketToolsInspector = memo<
  BuiltinInspectorProps<SearchMarketToolsParams, SearchMarketToolsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.query || partialArgs?.query;
  const category = args?.category || partialArgs?.category;
  const displayText = query || category;

  const resultCount = pluginState?.tools?.length ?? 0;
  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={displayText}
      title={t('builtins.builtin-agent-builder.apiName.searchMarketTools')}
      meta={
        !active &&
        pluginState?.tools &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: resultCount })
          : t('builtins.builtin-agent-builder.inspector.noResults'))
      }
    />
  );
});

SearchMarketToolsInspector.displayName = 'SearchMarketToolsInspector';

export default SearchMarketToolsInspector;
