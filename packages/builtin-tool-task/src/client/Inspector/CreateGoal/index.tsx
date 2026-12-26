'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateGoalParams, CreateGoalState } from '../../../types';

const CreateGoalInspector = memo<BuiltinInspectorProps<CreateGoalParams, CreateGoalState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');
    const name = args?.name || partialArgs?.name || pluginState?.name;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={name}
        title={t('builtins.builtin-goal.apiName.createGoal')}
      />
    );
  },
);

CreateGoalInspector.displayName = 'CreateGoalInspector';

export default CreateGoalInspector;
