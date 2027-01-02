'use client';

import type { SearchFilesState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';

interface SearchFilesArgs {
  keyword?: string;
  keywords?: string;
  query?: string;
}

interface CreateSearchLocalFilesInspectorOptions {
  noResultsKey: string;
  translationKey: string;
}

export const createSearchLocalFilesInspector = ({
  translationKey,
  noResultsKey,
}: CreateSearchLocalFilesInspectorOptions) => {
  const Inspector = memo<BuiltinInspectorProps<SearchFilesArgs, SearchFilesState>>(
    ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
      const { t } = useTranslation('plugin');

      // Support all keyword field variants
      const query =
        args?.keyword ||
        args?.keywords ||
        args?.query ||
        partialArgs?.keyword ||
        partialArgs?.keywords ||
        partialArgs?.query ||
        '';

      const active = isArgumentsStreaming || isLoading;
      const resultCount = pluginState?.results?.length ?? pluginState?.totalCount;

      return (
        <InspectorRow
          active={active}
          subject={query}
          title={t(translationKey as any)}
          meta={
            !active &&
            // A failed call reports a count of 0, which is not the same as finding nothing.
            !result?.error &&
            typeof resultCount === 'number' &&
            (resultCount > 0
              ? t('builtins.inspector.results', { count: resultCount })
              : t(noResultsKey as any))
          }
        />
      );
    },
  );
  Inspector.displayName = 'SearchLocalFilesInspector';
  return Inspector;
};
