'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReplaceDocumentContentArgs, ReplaceDocumentContentState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const ReplaceDocumentContentInspector = memo<
  BuiltinInspectorProps<ReplaceDocumentContentArgs, ReplaceDocumentContentState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const content = args?.content || partialArgs?.content;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={pluginState?.title || formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.replaceDocumentContent')}
      meta={
        typeof content === 'string' &&
        content.length > 0 &&
        t('builtins.lobe-agent-documents.inspector.chars', { count: content.length })
      }
    />
  );
});

ReplaceDocumentContentInspector.displayName = 'ReplaceDocumentContentInspector';

export default ReplaceDocumentContentInspector;
