'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import type { RunFlowStepParams } from '../../../types';

export const RunFlowStepInspector = memo<BuiltinInspectorProps<RunFlowStepParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const stepId = args?.stepId || partialArgs?.stepId;
    const activeGroupId = useAgentGroupStore(agentGroupSelectors.activeGroupId);
    const title = useAgentGroupStore(
      (s) =>
        agentGroupSelectors
          .getGroupById(activeGroupId ?? '')(s)
          ?.config?.flow?.steps.find((step) => step.id === stepId)?.title,
    );

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={title}
        title={t('builtins.builtin-group-management.apiName.runFlowStep')}
      />
    );
  },
);

RunFlowStepInspector.displayName = 'RunFlowStepInspector';

export default RunFlowStepInspector;
