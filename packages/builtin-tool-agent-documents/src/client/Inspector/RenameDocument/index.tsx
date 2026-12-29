'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { RenameDocumentArgs, RenameDocumentState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const RenameDocumentInspector = memo<
  BuiltinInspectorProps<RenameDocumentArgs, RenameDocumentState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const newTitle = args?.newTitle || partialArgs?.newTitle;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.renameDocument')}
      to={newTitle}
    />
  );
});

RenameDocumentInspector.displayName = 'RenameDocumentInspector';

export default RenameDocumentInspector;
