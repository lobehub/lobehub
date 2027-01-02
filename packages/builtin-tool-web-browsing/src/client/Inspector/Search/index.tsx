'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps, SearchQuery, UniformSearchResponse } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export const SearchInspector = memo<BuiltinInspectorProps<SearchQuery, UniformSearchResponse>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const query = args?.query || partialArgs?.query || '';
    // The read path drops the hit list and pins its size as `resultCount`; the
    // array is only here for a payload stored before that.
    const resultCount = pluginState?.resultCount ?? pluginState?.results?.length ?? 0;
    const hasSettled = !!pluginState?.results || typeof pluginState?.resultCount === 'number';

    const active = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={active}
        subject={query}
        title={t('builtins.lobe-web-browsing.apiName.search')}
        meta={
          !active &&
          hasSettled &&
          (resultCount > 0
            ? t('builtins.inspector.results', { count: resultCount })
            : t('builtins.lobe-web-browsing.inspector.noResults'))
        }
      />
    );
  },
);

SearchInspector.displayName = 'SearchInspector';

export default SearchInspector;
