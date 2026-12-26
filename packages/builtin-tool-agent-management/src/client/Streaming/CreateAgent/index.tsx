'use client';

import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import {
  agentDisplayName,
  agentSecondaryDisplayName,
  type BuiltinStreamingProps,
} from '@lobechat/types';
import { memo } from 'react';

import type { CreateAgentParams } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

export const CreateAgentStreaming = memo<BuiltinStreamingProps<CreateAgentParams>>(({ args }) => {
  const { avatar, name, title, description, systemRole, plugins, model, provider } = args || {};

  if (!name && !title && !description && !systemRole && !plugins?.length) return null;

  return (
    <ToolResult>
      <AgentConfigSections
        animated
        avatar={avatar}
        description={description}
        model={model}
        plugins={plugins}
        provider={provider}
        role={agentSecondaryDisplayName(args)}
        systemRole={systemRole}
        title={agentDisplayName(args)}
      />
    </ToolResult>
  );
});

CreateAgentStreaming.displayName = 'CreateAgentStreaming';

export default CreateAgentStreaming;
