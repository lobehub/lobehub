'use client';

import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import {
  agentDisplayName,
  agentSecondaryDisplayName,
  type BuiltinRenderProps,
} from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetAgentDetailParams, GetAgentDetailState } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

export const GetAgentDetailRender = memo<
  BuiltinRenderProps<GetAgentDetailParams, GetAgentDetailState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  const meta = pluginState?.meta;
  const config = pluginState?.config;

  if (!meta && !config) return null;

  return (
    <ToolResult>
      <AgentConfigSections
        agentId={pluginState?.agentId}
        avatar={meta?.avatar}
        backgroundColor={meta?.backgroundColor}
        description={meta?.description}
        model={config?.model}
        plugins={config?.plugins}
        provider={config?.provider}
        role={agentSecondaryDisplayName(meta)}
        speakingStyle={config?.speakingStyle}
        systemRole={config?.systemRole}
        tags={meta?.tags}
        title={meta && agentDisplayName(meta, t('toolResult.agent.untitled'))}
      />
    </ToolResult>
  );
});

GetAgentDetailRender.displayName = 'GetAgentDetailRender';

export default GetAgentDetailRender;
