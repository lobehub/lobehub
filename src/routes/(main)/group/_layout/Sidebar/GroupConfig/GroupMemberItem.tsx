'use client';

import { Flexbox, Tag } from '@lobehub/ui';
import { type ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import NavItem from '@/features/NavPanel/components/NavItem';

interface GroupMemberItemProps {
  actions?: ReactNode;
  agentId?: string;
  avatar?: string;
  background?: string;
  isExternal?: boolean;
  isLeader?: boolean;
  onClick?: () => void;
  /** What the member is doing right now. */
  status?: ReactNode;
  title: string;
}

const GroupMemberItem = memo<GroupMemberItemProps>(
  ({ title, agentId, avatar, background, actions, isExternal, isLeader, onClick, status }) => {
    const { t } = useTranslation('chat');

    return (
      <NavItem
        actions={actions}
        slots={{ titleSuffix: status }}
        icon={
          <AgentAvatar
            agentId={agentId}
            avatar={avatar}
            background={background}
            name={title}
            shape={'circle'}
            size={24}
            style={{ flex: 'none' }}
          />
        }
        title={
          <Flexbox horizontal align="center" gap={4}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {title}
            </span>
            {isLeader && (
              <Tag color={'blue'} size="small" style={{ flexShrink: 0 }}>
                {t('supervisor.label')}
              </Tag>
            )}
            {isExternal && (
              <Tag size="small" style={{ flexShrink: 0 }}>
                {t('group.profile.external')}
              </Tag>
            )}
          </Flexbox>
        }
        onClick={onClick}
      />
    );
  },
);

export default GroupMemberItem;
