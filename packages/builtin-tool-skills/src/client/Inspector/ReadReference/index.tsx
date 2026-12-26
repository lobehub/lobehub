'use client';

import { FilePathDisplay, InspectorRow } from '@lobechat/shared-tool-ui/components';
import { type BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReadReferenceParams, ReadReferenceState } from '../../../types';

export const ReadReferenceInspector = memo<
  BuiltinInspectorProps<ReadReferenceParams, ReadReferenceState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const path = args?.path || partialArgs?.path || '';
  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={path && <FilePathDisplay filePath={path} />}
      title={t('builtins.builtin-skills.apiName.readReference')}
    />
  );
});

ReadReferenceInspector.displayName = 'ReadReferenceInspector';
