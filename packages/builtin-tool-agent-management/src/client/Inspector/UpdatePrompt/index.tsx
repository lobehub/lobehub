'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdatePromptParams } from '../../../types';
import { useAgentSubject } from '../useAgentSubject';

export const UpdatePromptInspector = memo<BuiltinInspectorProps<UpdatePromptParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const agentId = args?.agentId || partialArgs?.agentId;

    const agent = useAgentSubject(agentId);

    return (
      <InspectorRow
        {...agent}
        active={isArgumentsStreaming || isLoading}
        title={t('builtins.lobe-agent-management.inspector.updatePrompt.title')}
      />
    );
  },
);

UpdatePromptInspector.displayName = 'UpdatePromptInspector';

export default UpdatePromptInspector;
