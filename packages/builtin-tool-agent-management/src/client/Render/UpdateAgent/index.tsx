'use client';

import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { UpdateAgentParams } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';

const safeParse = (val: unknown): Record<string, any> | undefined => {
  if (!val) return undefined;
  if (typeof val === 'object') return val as Record<string, any>;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return typeof parsed === 'object' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
};

export const UpdateAgentRender = memo<BuiltinRenderProps<UpdateAgentParams>>(({ args }) => {
  const config = safeParse(args?.config);
  const meta = safeParse(args?.meta);

  const changes = {
    description: meta?.description,
    model: config?.model,
    provider: config?.provider,
    systemRole: config?.systemRole,
    title: meta?.title,
  };

  if (!Object.values(changes).some(Boolean)) return null;

  return (
    <ToolResult>
      <AgentConfigSections {...changes} />
    </ToolResult>
  );
});

UpdateAgentRender.displayName = 'UpdateAgentRender';

export default UpdateAgentRender;
