'use client';

import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { agentDisplayName, agentSecondaryDisplayName } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import type { SearchAgentParams, SearchAgentState } from '../../../types';

export const SearchAgentRender = memo<BuiltinRenderProps<SearchAgentParams, SearchAgentState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const agents = pluginState?.agents || [];

    if (agents.length === 0)
      return (
        <ToolResult>
          <ToolResultEmpty>
            {t('builtins.builtin-agent-builder.inspector.noResults')}
          </ToolResultEmpty>
        </ToolResult>
      );

    return (
      <ToolResult>
        <ToolResultList>
          {agents.map((agent) => {
            const displayName = agentDisplayName(agent, t('toolResult.agent.untitled'));
            const role = agentSecondaryDisplayName(agent);

            return (
              <ToolResultRow
                description={[role, agent.description].filter(Boolean).join(' · ')}
                key={agent.id}
                title={displayName}
                icon={
                  <AgentAvatar
                    agentId={agent.id}
                    avatar={agent.avatar}
                    background={agent.backgroundColor || cssVar.colorBgContainer}
                    shape={'square'}
                    size={32}
                    title={displayName}
                  />
                }
                tags={
                  <>
                    {agent.heteroType && (
                      <Tag size={'small'}>
                        {HETEROGENEOUS_TYPE_LABELS[agent.heteroType] ?? agent.heteroType}
                      </Tag>
                    )}
                    {agent.isMarket && <Tag size={'small'}>{t('toolResult.agent.market')}</Tag>}
                  </>
                }
              />
            );
          })}
        </ToolResultList>
      </ToolResult>
    );
  },
);

SearchAgentRender.displayName = 'SearchAgentRender';

export default SearchAgentRender;
