'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchMemoryParams, SearchUserMemoryState } from '../../../types';

export const SearchUserMemoryInspector = memo<
  BuiltinInspectorProps<SearchMemoryParams, SearchUserMemoryState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  // `queries` comes from raw model tool-call args; a model may emit a scalar where
  // `string[]` is expected, so `.join` guards against a non-array crashing render.
  const joinQueries = (queries: unknown) => (Array.isArray(queries) ? queries.join(', ') : '');
  const query = joinQueries(args?.queries) || joinQueries(partialArgs?.queries);

  // pluginState is SearchMemoryResult directly — except once the read path has
  // projected it, when the buckets are gone and their total is pinned instead.
  const resultCount =
    pluginState?.resultCount ??
    (pluginState?.activities?.length ?? 0) +
      (pluginState?.contexts?.length ?? 0) +
      (pluginState?.identities?.length ?? 0) +
      (pluginState?.preferences?.length ?? 0);
  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={query}
      title={t('builtins.builtin-user-memory.apiName.searchUserMemory')}
      meta={
        !active &&
        pluginState &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: resultCount })
          : t('builtins.builtin-user-memory.inspector.noResults'))
      }
    />
  );
});

SearchUserMemoryInspector.displayName = 'SearchUserMemoryInspector';

export default SearchUserMemoryInspector;
