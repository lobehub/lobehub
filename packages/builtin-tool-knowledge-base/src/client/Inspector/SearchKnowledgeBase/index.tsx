'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchKnowledgeBaseArgs, SearchKnowledgeBaseState } from '../../..';
import { listSearchHits } from '../../../searchHits';

export const SearchKnowledgeBaseInspector = memo<
  BuiltinInspectorProps<SearchKnowledgeBaseArgs, SearchKnowledgeBaseState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.query || partialArgs?.query || '';
  // One hit per file or document, as the card lists them.
  // The read path drops the hit lists and pins the size as `resultCount`; the
  // arrays are only here for a payload stored before that.
  const resultCount = pluginState?.resultCount ?? listSearchHits(pluginState).length;
  const hasSettled = !!pluginState?.fileResults || typeof pluginState?.resultCount === 'number';
  // No library was in scope, so nothing was searched — not the same as 0 hits.
  const isUnscoped = pluginState?.scope === 'none';

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={query}
      title={t('builtins.builtin-knowledge-base.apiName.searchKnowledgeBase')}
      meta={
        !active &&
        hasSettled &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: resultCount })
          : t(
              isUnscoped
                ? 'builtins.builtin-knowledge-base.inspector.noScope'
                : 'builtins.builtin-knowledge-base.inspector.noResults',
            ))
      }
    />
  );
});

SearchKnowledgeBaseInspector.displayName = 'SearchKnowledgeBaseInspector';
