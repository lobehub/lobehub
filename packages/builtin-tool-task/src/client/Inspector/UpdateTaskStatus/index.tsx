'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps, TaskStatus } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateTaskStatusParams, UpdateTaskStatusState } from '../../../types';

export const UpdateTaskStatusInspector = memo<
  BuiltinInspectorProps<UpdateTaskStatusParams, UpdateTaskStatusState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const { t: tChat } = useTranslation('chat');

  const identifier = pluginState?.identifier ?? args?.identifier ?? partialArgs?.identifier;
  const status = (args?.status || partialArgs?.status) as TaskStatus | undefined;
  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      meta={status && tChat(`taskDetail.status.${status}` as any, { defaultValue: status })}
      subject={identifier}
      title={t('builtins.lobe-task.apiName.updateTaskStatus')}
    />
  );
});

UpdateTaskStatusInspector.displayName = 'UpdateTaskStatusInspector';

export default UpdateTaskStatusInspector;
