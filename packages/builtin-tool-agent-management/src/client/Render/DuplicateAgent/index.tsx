'use client';

import { AGENT_CHAT_URL } from '@lobechat/const';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ArrowRight } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import type { DuplicateAgentParams, DuplicateAgentState } from '../../../types';

/** The copy, as a way in. Which agent it was made from is in the title row. */
export const DuplicateAgentRender = memo<
  BuiltinRenderProps<DuplicateAgentParams, DuplicateAgentState>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const navigate = useNavigate();
  const newAgentId = pluginState?.success ? pluginState.newAgentId : undefined;
  const meta = useAgentStore((s) =>
    newAgentId ? agentSelectors.getAgentMetaById(newAgentId)(s) : undefined,
  );

  if (!newAgentId) return null;

  const title = meta?.title || args?.newTitle || t('toolResult.agent.untitled');

  return (
    <ToolResult>
      <ToolResultList>
        <ToolResultRow
          actions={<Icon color={cssVar.colorTextTertiary} icon={ArrowRight} />}
          description={meta?.description}
          title={title}
          icon={
            <AgentAvatar
              agentId={newAgentId}
              avatar={meta?.avatar}
              background={meta?.backgroundColor ?? undefined}
              shape={'square'}
              size={32}
              title={title}
            />
          }
          onClick={() => navigate(AGENT_CHAT_URL(newAgentId))}
        />
      </ToolResultList>
    </ToolResult>
  );
});

DuplicateAgentRender.displayName = 'DuplicateAgentRender';

export default DuplicateAgentRender;
