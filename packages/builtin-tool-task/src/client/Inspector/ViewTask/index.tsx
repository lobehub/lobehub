'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ViewTaskParams, ViewTaskState } from '../../../types';

export const ViewTaskInspector = memo<BuiltinInspectorProps<ViewTaskParams, ViewTaskState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const identifier = pluginState?.identifier ?? args?.identifier ?? partialArgs?.identifier;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={identifier}
        title={t('builtins.lobe-task.apiName.viewTask')}
      />
    );
  },
);

ViewTaskInspector.displayName = 'ViewTaskInspector';

export default ViewTaskInspector;
