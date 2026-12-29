'use client';

import type { ReplaceTextArgs } from '@lobechat/editor-runtime';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReplaceTextState } from '../../../types';

export const ReplaceTextInspector = memo<BuiltinInspectorProps<ReplaceTextArgs, ReplaceTextState>>(
  ({ args, partialArgs, isArgumentsStreaming, pluginState }) => {
    const { t } = useTranslation('plugin');

    const from = args?.searchText || partialArgs?.searchText;
    const to = args?.newText ?? partialArgs?.newText;

    const count = pluginState?.replacementCount ?? 0;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        meta={count > 0 && t('builtins.builtin-page-agent.apiName.replaceText.count', { count })}
        subject={from}
        to={to === '' ? t('builtins.builtin-page-agent.apiName.replaceText.empty') : to}
        title={t(
          isArgumentsStreaming && !from
            ? 'builtins.builtin-page-agent.apiName.replaceText.init'
            : 'builtins.builtin-page-agent.apiName.replaceText',
        )}
      />
    );
  },
);

ReplaceTextInspector.displayName = 'ReplaceTextInspector';

export default ReplaceTextInspector;
