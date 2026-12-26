'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchAgentParams, SearchAgentSource } from '../../../types';

const getSourceTitleKey = (source: SearchAgentSource = 'all') => {
  switch (source) {
    case 'user': {
      return 'builtins.lobe-agent-management.inspector.searchAgent.user';
    }
    case 'market': {
      return 'builtins.lobe-agent-management.inspector.searchAgent.market';
    }
    default: {
      return 'builtins.lobe-agent-management.inspector.searchAgent.all';
    }
  }
};

export const SearchAgentInspector = memo<BuiltinInspectorProps<SearchAgentParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const keyword = args?.keyword || partialArgs?.keyword;
    const source = args?.source || partialArgs?.source || 'all';

    const titleKey = useMemo(() => getSourceTitleKey(source), [source]);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={keyword}
        title={t(titleKey)}
      />
    );
  },
);

SearchAgentInspector.displayName = 'SearchAgentInspector';

export default SearchAgentInspector;
