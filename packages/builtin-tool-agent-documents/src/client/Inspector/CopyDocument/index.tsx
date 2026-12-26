'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CopyDocumentArgs, CopyDocumentState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const CopyDocumentInspector = memo<
  BuiltinInspectorProps<CopyDocumentArgs, CopyDocumentState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const newTitle = args?.newTitle || partialArgs?.newTitle;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.copyDocument')}
      to={newTitle}
    />
  );
});

CopyDocumentInspector.displayName = 'CopyDocumentInspector';

export default CopyDocumentInspector;
