'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { DuplicateAgentParams } from '../../../types';
import { useAgentSubject } from '../useAgentSubject';

export const DuplicateAgentInspector = memo<BuiltinInspectorProps<DuplicateAgentParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const agentId = args?.agentId || partialArgs?.agentId;
    const newTitle = args?.newTitle || partialArgs?.newTitle;

    const agent = useAgentSubject(agentId);

    return (
      <InspectorRow
        {...agent}
        active={isArgumentsStreaming || isLoading}
        title={t('builtins.lobe-agent-management.inspector.duplicateAgent.title')}
        to={newTitle}
      />
    );
  },
);

DuplicateAgentInspector.displayName = 'DuplicateAgentInspector';

export default DuplicateAgentInspector;
