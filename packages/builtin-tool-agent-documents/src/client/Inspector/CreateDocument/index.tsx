'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateDocumentArgs, CreateDocumentState } from '../../../types';

export const CreateDocumentInspector = memo<
  BuiltinInspectorProps<CreateDocumentArgs, CreateDocumentState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const title = args?.title || partialArgs?.title;
  const scope = args?.scope || partialArgs?.scope;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      meta={scope && t(`builtins.lobe-agent-documents.inspector.scope.${scope}` as const)}
      subject={title}
      title={t('builtins.lobe-agent-documents.apiName.createDocument')}
    />
  );
});

CreateDocumentInspector.displayName = 'CreateDocumentInspector';

export default CreateDocumentInspector;
