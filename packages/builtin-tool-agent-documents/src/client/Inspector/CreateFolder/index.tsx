'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateFolderArgs, CreateFolderState } from '../../../types';

export const CreateFolderInspector = memo<
  BuiltinInspectorProps<CreateFolderArgs, CreateFolderState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const title = args?.title || partialArgs?.title;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title}
      title={t('builtins.lobe-agent-documents.apiName.createFolder')}
    />
  );
});

CreateFolderInspector.displayName = 'CreateFolderInspector';

export default CreateFolderInspector;
