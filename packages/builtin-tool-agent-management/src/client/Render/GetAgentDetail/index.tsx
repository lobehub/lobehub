'use client';

import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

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
      {meta && (
        <ToolResultList>
          <ToolResultRow
            description={meta.description}
            title={meta.title || t('toolResult.agent.untitled')}
            icon={
              <AgentAvatar
                agentId={pluginState?.agentId}
                avatar={meta.avatar}
                background={meta.backgroundColor || cssVar.colorBgContainer}
                shape={'square'}
                size={32}
                title={meta.title || undefined}
              />
            }
          />
        </ToolResultList>
      )}
      <AgentConfigSections
        model={config?.model}
        plugins={config?.plugins}
        provider={config?.provider}
        systemRole={config?.systemRole}
        tags={meta?.tags}
      />
    </ToolResult>
  );
});

GetAgentDetailRender.displayName = 'GetAgentDetailRender';

export default GetAgentDetailRender;
