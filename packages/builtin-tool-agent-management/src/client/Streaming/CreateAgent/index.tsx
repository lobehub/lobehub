'use client';

import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { CreateAgentParams } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

export const CreateAgentStreaming = memo<BuiltinStreamingProps<CreateAgentParams>>(({ args }) => {
  const { avatar, title, description, systemRole, plugins, model, provider } = args || {};

  if (!title && !description && !systemRole && !plugins?.length) return null;

  return (
    <ToolResult>
      <AgentConfigSections
        animated
        avatar={avatar}
        description={description}
        model={model}
        plugins={plugins}
        provider={provider}
        systemRole={systemRole}
        title={title}
      />
    </ToolResult>
  );
});

CreateAgentStreaming.displayName = 'CreateAgentStreaming';

export default CreateAgentStreaming;
