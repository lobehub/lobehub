'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { RemoveIdentityMemoryParams, RemoveIdentityMemoryState } from '../../../types';

export const RemoveIdentityMemoryInspector = memo<
  BuiltinInspectorProps<RemoveIdentityMemoryParams, RemoveIdentityMemoryState>
>(({ isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.builtin-user-memory.apiName.removeIdentityMemory')}
    />
  );
});

RemoveIdentityMemoryInspector.displayName = 'RemoveIdentityMemoryInspector';

export default RemoveIdentityMemoryInspector;
