'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { QueryTaxonomyOptionsParams, QueryTaxonomyOptionsState } from '../../../types';

const getTotalOptions = (state?: QueryTaxonomyOptionsState) => {
  if (!state) return 0;

  return (
    state.categories.length +
    state.labels.length +
    state.relationships.length +
    state.roles.length +
    state.statuses.length +
    state.tags.length +
    state.types.length
  );
};

export const QueryTaxonomyOptionsInspector = memo<
  BuiltinInspectorProps<QueryTaxonomyOptionsParams, QueryTaxonomyOptionsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.q || partialArgs?.q || '';
  const resultCount = getTotalOptions(pluginState);

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={query}
      title={t('builtins.builtin-user-memory.apiName.queryTaxonomyOptions')}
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

QueryTaxonomyOptionsInspector.displayName = 'QueryTaxonomyOptionsInspector';

export default QueryTaxonomyOptionsInspector;
