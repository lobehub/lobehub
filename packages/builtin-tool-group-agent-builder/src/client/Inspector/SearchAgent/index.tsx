'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchAgentParams, SearchAgentState } from '../../../types';

export const SearchAgentInspector = memo<
  BuiltinInspectorProps<SearchAgentParams, SearchAgentState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.query || partialArgs?.query;

  const resultCount = pluginState?.total ?? pluginState?.agents?.length ?? 0;
  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={query}
      title={t('builtins.builtin-group-agent-builder.apiName.searchAgent')}
      meta={
        !active &&
        pluginState?.agents &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: resultCount })
          : t('builtins.builtin-group-agent-builder.inspector.noResults'))
      }
    />
  );
});

SearchAgentInspector.displayName = 'SearchAgentInspector';

export default SearchAgentInspector;
