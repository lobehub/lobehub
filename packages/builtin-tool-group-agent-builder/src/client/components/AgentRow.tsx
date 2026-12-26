'use client';

import { ToolResultRow, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import ToolTag from '@/features/ToolTag';

export interface AgentRowProps {
  /** The prompt is still being written. */
  animated?: boolean;
  avatar?: string;
  description?: string;
  error?: string | false;
  systemRole?: string;
  title?: string;
  tools?: string[];
}

/** An agent that joins the group: who it is and what it can use. Unfolds to its prompt. */
export const AgentRow = memo<AgentRowProps>(
  ({ animated, avatar, description, error, systemRole, title, tools }) => {
    const { t } = useTranslation('plugin');

    return (
      <ToolResultRow
        description={description}
        error={error}
        icon={<Avatar avatar={avatar} shape={'square'} size={32} title={title} />}
        title={title || t('toolResult.agent.untitled')}
        detail={
          systemRole && (
            <ToolResultText
              animated={animated}
              follow={animated}
              label={t('toolResult.agent.systemRole')}
            >
              {systemRole}
            </ToolResultText>
          )
        }
        meta={
          !!tools?.length && (
            <Flexbox horizontal align={'center'} gap={8}>
              {tools.slice(0, 3).map((tool) => (
                <ToolTag identifier={tool} key={tool} variant={'compact'} />
              ))}
              {tools.length > 3 && `+${tools.length - 3}`}
            </Flexbox>
          )
        }
      />
    );
  },
);

AgentRow.displayName = 'GroupAgentRow';
