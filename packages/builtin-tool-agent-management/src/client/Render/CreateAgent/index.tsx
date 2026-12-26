'use client';

import { AGENT_CHAT_URL } from '@lobechat/const';
import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import {
  agentDisplayName,
  agentSecondaryDisplayName,
  type BuiltinRenderProps,
} from '@lobechat/types';
import { memo } from 'react';
import { useNavigate } from 'react-router';

import type { CreateAgentParams, CreateAgentState } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

export const CreateAgentRender = memo<BuiltinRenderProps<CreateAgentParams, CreateAgentState>>(
  ({ args, pluginState }) => {
    const navigate = useNavigate();
    const { name, title, description, systemRole, plugins, model, provider, avatar } = args || {};
    const agentId = pluginState?.success ? pluginState.agentId : undefined;

    if (!name && !title && !description && !systemRole && !plugins?.length) return null;

    return (
      <ToolResult>
        <AgentConfigSections
          agentId={agentId}
          avatar={avatar}
          description={description}
          model={model}
          plugins={plugins}
          provider={provider}
          role={agentSecondaryDisplayName(args)}
          systemRole={systemRole}
          title={agentDisplayName(args)}
          onClick={agentId ? () => navigate(AGENT_CHAT_URL(agentId)) : undefined}
        />
      </ToolResult>
    );
  },
);

CreateAgentRender.displayName = 'CreateAgentRender';

export default CreateAgentRender;
