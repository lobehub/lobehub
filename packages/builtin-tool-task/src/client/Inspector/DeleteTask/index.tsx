'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { DeleteTaskParams, DeleteTaskState } from '../../../types';

export const DeleteTaskInspector = memo<BuiltinInspectorProps<DeleteTaskParams, DeleteTaskState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const identifier = pluginState?.identifier ?? args?.identifier ?? partialArgs?.identifier;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={identifier}
        title={t('builtins.lobe-task.apiName.deleteTask')}
      />
    );
  },
);

DeleteTaskInspector.displayName = 'DeleteTaskInspector';

export default DeleteTaskInspector;
