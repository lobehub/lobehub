'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateTaskParams, CreateTaskState } from '../../../types';

export const CreateTaskInspector = memo<BuiltinInspectorProps<CreateTaskParams, CreateTaskState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const name = args?.name || partialArgs?.name;
    const identifier = pluginState?.identifier;
    const parentIdentifier = args?.parentIdentifier || partialArgs?.parentIdentifier;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={name}
        title={t('builtins.lobe-task.apiName.createTask')}
        meta={[
          identifier,
          parentIdentifier &&
            t('builtins.lobe-task.create.subtaskOf', { parent: parentIdentifier }),
        ]}
      />
    );
  },
);

CreateTaskInspector.displayName = 'CreateTaskInspector';

export default CreateTaskInspector;
