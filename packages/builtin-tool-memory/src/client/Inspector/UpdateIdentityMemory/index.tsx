'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateIdentityMemoryParams, UpdateIdentityMemoryState } from '../../../types';

export const UpdateIdentityMemoryInspector = memo<
  BuiltinInspectorProps<UpdateIdentityMemoryParams, UpdateIdentityMemoryState>
>(({ isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.builtin-user-memory.apiName.updateIdentityMemory')}
    />
  );
});

UpdateIdentityMemoryInspector.displayName = 'UpdateIdentityMemoryInspector';

export default UpdateIdentityMemoryInspector;
