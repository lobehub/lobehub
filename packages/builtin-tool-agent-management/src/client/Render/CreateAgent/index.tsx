'use client';

import { AGENT_CHAT_URL } from '@lobechat/const';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Avatar, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ArrowRight } from 'lucide-react';
import { memo } from 'react';
import { useNavigate } from 'react-router';

import type { CreateAgentParams, CreateAgentState } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

export const CreateAgentRender = memo<BuiltinRenderProps<CreateAgentParams, CreateAgentState>>(
  ({ args, pluginState }) => {
    const navigate = useNavigate();
    const { title, description, systemRole, plugins, model, provider, avatar } = args || {};
    const agentId = pluginState?.success ? pluginState.agentId : undefined;

    if (agentId)
      return (
        <ToolResult>
          <ToolResultList>
            <ToolResultRow
              actions={<Icon color={cssVar.colorTextTertiary} icon={ArrowRight} />}
              description={description}
              title={title}
              icon={
                <Avatar
                  avatar={avatar || '🤖'}
                  shape={'square'}
                  size={32}
                  title={title || undefined}
                />
              }
              onClick={() => navigate(AGENT_CHAT_URL(agentId))}
            />
          </ToolResultList>
        </ToolResult>
      );

    if (!title && !description && !systemRole && !plugins?.length) return null;

    return (
      <ToolResult>
        <AgentConfigSections
          description={description}
          model={model}
          plugins={plugins}
          provider={provider}
          systemRole={systemRole}
          title={title}
        />
      </ToolResult>
    );
  },
);

CreateAgentRender.displayName = 'CreateAgentRender';

export default CreateAgentRender;
