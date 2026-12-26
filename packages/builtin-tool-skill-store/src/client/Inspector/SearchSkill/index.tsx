'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cssVar, cx, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { SearchSkillParams, SearchSkillState } from '../../../types';

export const SearchSkillInspector = memo<
  BuiltinInspectorProps<SearchSkillParams, SearchSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const query = args?.query || args?.q || partialArgs?.query || partialArgs?.q || '';
  const resultCount = pluginState?.items?.length ?? 0;
  const total = pluginState?.total ?? resultCount;
  const hasResults = resultCount > 0;

  if (isArgumentsStreaming && !query) {
    return (
      <div className={inspectorTextStyles.root}>
        <span className={shinyTextStyles.shinyText}>
          {t('builtins.builtin-skill-store.apiName.searchSkill')}
        </span>
      </div>
    );
  }

  return (
    <div className={inspectorTextStyles.root}>
      <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
        {t('builtins.builtin-skill-store.apiName.searchSkill')}:{'\u00A0'}
      </span>
      {query && <span className={highlightTextStyles.primary}>{query}</span>}
      {!isLoading &&
        !isArgumentsStreaming &&
        pluginState &&
        (hasResults ? (
          <span style={{ marginInlineStart: 4 }}>({total})</span>
        ) : (
          <Text
            as={'span'}
            color={cssVar.colorTextDescription}
            fontSize={12}
            style={{ marginInlineStart: 4 }}
          >
            ({t('builtins.builtin-skill-store.inspector.noResults')})
          </Text>
        ))}
    </div>
  );
});

SearchSkillInspector.displayName = 'SearchSkillInspector';
