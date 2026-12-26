'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { type CodexWebSearchArgs, getWebSearchQuery } from './webSearchUtils';

const WebSearchInspector = memo<BuiltinInspectorProps<CodexWebSearchArgs, CodexWebSearchArgs>>(
  ({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const label = t('builtins.codex.apiName.web_search', { defaultValue: 'Search the web' });
    const query =
      getWebSearchQuery(args) || getWebSearchQuery(partialArgs) || getWebSearchQuery(pluginState);

    return (
      <InspectorRow active={isArgumentsStreaming || isLoading} subject={query} title={label} />
    );
  },
);

WebSearchInspector.displayName = 'CodexWebSearchInspector';

export default WebSearchInspector;
