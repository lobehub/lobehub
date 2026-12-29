'use client';

import { ToolResult } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import type { UpdateAgentParams } from '../../../types';
import { AgentConfigSections } from '../../components/AgentConfigSections';
import { resolveUpdatedIdentity } from './updatedIdentity';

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

  const agentId = args?.agentId;
  const agent = useAgentStore((s) =>
    agentId ? agentSelectors.getAgentMetaById(agentId)(s) : undefined,
  );

  const identity = resolveUpdatedIdentity(meta, agent);
  const changes = {
    backgroundColor: meta?.backgroundColor,
    description: meta?.description,
    model: config?.model,
    plugins: config?.plugins,
    provider: config?.provider,
    speakingStyle: safeParse(config?.chatConfig)?.speakingStyle,
    systemRole: config?.systemRole,
    tags: meta?.tags,
  };

  if (!identity && !Object.values(changes).some(Boolean)) return null;

  return (
    <ToolResult>
      <AgentConfigSections
        {...changes}
        agentId={agentId}
        avatar={identity?.avatar}
        backgroundColor={changes.backgroundColor || agent?.backgroundColor}
        role={identity?.role}
        title={identity?.label}
      />
    </ToolResult>
  );
});

UpdateAgentRender.displayName = 'UpdateAgentRender';

export default UpdateAgentRender;
