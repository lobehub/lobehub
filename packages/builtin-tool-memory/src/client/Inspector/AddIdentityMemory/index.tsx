'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AddIdentityMemoryParams, AddIdentityMemoryState } from '../../../types';

export const AddIdentityMemoryInspector = memo<
  BuiltinInspectorProps<AddIdentityMemoryParams, AddIdentityMemoryState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const title = args?.title || partialArgs?.title;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title}
      title={t('builtins.builtin-user-memory.apiName.addIdentityMemory')}
    />
  );
});

AddIdentityMemoryInspector.displayName = 'AddIdentityMemoryInspector';

export default AddIdentityMemoryInspector;
