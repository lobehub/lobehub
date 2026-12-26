'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { agentDisplayName, type BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import type { CreateAgentParams } from '../../../types';

export const CreateAgentInspector = memo<BuiltinInspectorProps<CreateAgentParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const label = agentDisplayName(args) || agentDisplayName(partialArgs);
    const avatar = args?.avatar || partialArgs?.avatar;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={label}
        title={t('builtins.lobe-agent-management.inspector.createAgent.title')}
        subjectIcon={<AgentAvatar avatar={avatar} shape={'square'} size={16} title={label} />}
      />
    );
  },
);

CreateAgentInspector.displayName = 'CreateAgentInspector';

export default CreateAgentInspector;
