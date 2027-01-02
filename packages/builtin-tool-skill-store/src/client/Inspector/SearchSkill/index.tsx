'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchSkillParams, SearchSkillState } from '../../../types';

export const SearchSkillInspector = memo<
  BuiltinInspectorProps<SearchSkillParams, SearchSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.query || args?.q || partialArgs?.query || partialArgs?.q || '';
  const resultCount = pluginState?.items?.length ?? 0;
  const total = pluginState?.total ?? resultCount;

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={query}
      title={t('builtins.builtin-skill-store.apiName.searchSkill')}
      meta={
        !active &&
        pluginState &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: total })
          : t('builtins.builtin-skill-store.inspector.noResults'))
      }
    />
  );
});

SearchSkillInspector.displayName = 'SearchSkillInspector';
