'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { RunTaskParams, RunTaskState } from '../../../types';

export const RunTaskInspector = memo<BuiltinInspectorProps<RunTaskParams, RunTaskState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const params = args || partialArgs || ({} as Partial<RunTaskParams>);
    const identifier = pluginState?.identifier ?? params.identifier;
    const continueTopicId = params.continueTopicId;
    const prompt = params.prompt;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        meta={[continueTopicId && t('builtins.lobe-task.run.continueTopic'), prompt]}
        subject={identifier}
        title={t('builtins.lobe-task.apiName.runTask')}
      />
    );
  },
);

RunTaskInspector.displayName = 'RunTaskInspector';

export default RunTaskInspector;
