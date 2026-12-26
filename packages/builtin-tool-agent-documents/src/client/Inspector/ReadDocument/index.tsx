'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReadDocumentArgs, ReadDocumentState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const ReadDocumentInspector = memo<
  BuiltinInspectorProps<ReadDocumentArgs, ReadDocumentState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const title = pluginState?.title;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title || formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.readDocument')}
    />
  );
});

ReadDocumentInspector.displayName = 'ReadDocumentInspector';

export default ReadDocumentInspector;
