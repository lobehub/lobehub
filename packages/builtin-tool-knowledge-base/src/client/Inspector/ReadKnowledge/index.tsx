'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReadKnowledgeArgs, ReadKnowledgeState } from '../../..';

export const ReadKnowledgeInspector = memo<
  BuiltinInspectorProps<ReadKnowledgeArgs, ReadKnowledgeState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const fileIds = args?.fileIds || partialArgs?.fileIds || [];
  const fileCount = fileIds.length;
  const files = pluginState?.files || [];
  const firstFilename = files[0]?.filename;
  const remainingCount = files.length - 1;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.builtin-knowledge-base.apiName.readKnowledge')}
      meta={
        remainingCount > 0 &&
        t('builtins.builtin-knowledge-base.inspector.andMoreFiles', { count: remainingCount })
      }
      subject={
        firstFilename || (fileCount > 0 && t('builtins.inspector.files', { count: fileCount }))
      }
    />
  );
});

ReadKnowledgeInspector.displayName = 'ReadKnowledgeInspector';
