'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetAgentDetailParams, GetAgentDetailState } from '../../../types';
import { useAgentSubject } from '../useAgentSubject';

export const GetAgentDetailInspector = memo<
  BuiltinInspectorProps<GetAgentDetailParams, GetAgentDetailState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const agentId = args?.agentId || partialArgs?.agentId;
  const agent = useAgentSubject(agentId, pluginState?.meta);

  return (
    <InspectorRow
      {...agent}
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.lobe-agent-management.inspector.getAgentDetail.title')}
    />
  );
});

GetAgentDetailInspector.displayName = 'GetAgentDetailInspector';

export default GetAgentDetailInspector;
