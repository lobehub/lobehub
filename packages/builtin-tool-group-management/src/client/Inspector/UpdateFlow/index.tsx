'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateFlowParams } from '../../../types';

export const UpdateFlowInspector = memo<BuiltinInspectorProps<UpdateFlowParams>>(
  ({ isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={t('builtins.builtin-group-management.apiName.updateFlow')}
      />
    );
  },
);

UpdateFlowInspector.displayName = 'UpdateFlowInspector';

export default UpdateFlowInspector;
