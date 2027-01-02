'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdatePlanParams, UpdatePlanState } from '../../../types';

export const UpdatePlanInspector = memo<BuiltinInspectorProps<UpdatePlanParams, UpdatePlanState>>(
  ({ args, isArgumentsStreaming }) => {
    const { t } = useTranslation('plugin');

    const completed = args?.completed;
    const hasUpdates = args?.goal || args?.description || args?.context;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        title={t('builtins.lobe-agent.apiName.updatePlan')}
        meta={
          completed
            ? t('builtins.lobe-agent.apiName.updatePlan.completed')
            : hasUpdates && t('builtins.lobe-agent.apiName.updatePlan.modified')
        }
      />
    );
  },
);

UpdatePlanInspector.displayName = 'UpdatePlanInspector';

export default UpdatePlanInspector;
