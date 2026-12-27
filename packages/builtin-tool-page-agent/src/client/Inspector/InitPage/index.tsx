'use client';

import type { InitDocumentArgs } from '@lobechat/editor-runtime';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { InitDocumentState } from '../../../types';
import { AnimatedNumber } from '../../components/AnimatedNumber';

export const InitPageInspector = memo<BuiltinInspectorProps<InitDocumentArgs, InitDocumentState>>(
  ({ args, partialArgs, isArgumentsStreaming, pluginState }) => {
    const { t } = useTranslation('plugin');

    // Calculate lines and chars from markdown content
    const markdown = args?.markdown || partialArgs?.markdown || '';
    const lines = markdown ? markdown.split('\n').length : 0;
    const chars = markdown.length;

    // If we have state, use nodeCount as lines indicator
    const displayLines = pluginState?.nodeCount || lines;
    const hasContent = displayLines > 0 || chars > 0;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        meta={[
          displayLines > 0 && (
            <span key="lines">
              <AnimatedNumber value={displayLines} />{' '}
              {t('builtins.builtin-page-agent.apiName.initPage.lines')}
            </span>
          ),
          chars > 0 && (
            <span key="chars">
              <AnimatedNumber value={chars} />{' '}
              {t('builtins.builtin-page-agent.apiName.initPage.chars')}
            </span>
          ),
        ]}
        title={t(
          isArgumentsStreaming
            ? hasContent
              ? 'builtins.builtin-page-agent.apiName.initPage.creating'
              : 'builtins.builtin-page-agent.apiName.initPage'
            : 'builtins.builtin-page-agent.apiName.initPage.result',
        )}
      />
    );
  },
);

InitPageInspector.displayName = 'InitPageInspector';

export default InitPageInspector;
