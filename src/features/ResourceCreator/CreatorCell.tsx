'use client';

import type { ResourceCreatorAgent } from '@lobechat/types';
import { Flexbox, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/components/UserAvatar';

const AVATAR_SIZE = 18;

const styles = stylex.create({
  cell: {
    overflow: 'hidden',
    minWidth: 0,
  },
  name: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  unavailable: {
    color: cssVar.colorTextTertiary,
  },
});

/** The member a row belongs to. */
export interface CreatorMember {
  avatar?: string | null;
  name?: string | null;
}

/**
 * - `creator`: who made it. In a workspace that is the member; on a personal
 *   account, where the member is always you, the agent takes the place when one made it.
 * - `agent`: which agent made it on the member's behalf (workspace only).
 */
export type CreatorColumn = 'agent' | 'creator';

/** A workspace lists members and agents side by side; a personal account has one column. */
export const getCreatorColumns = (isWorkspace: boolean): CreatorColumn[] =>
  isWorkspace ? ['creator', 'agent'] : ['creator'];

const AgentName = memo<{ agent: ResourceCreatorAgent }>(({ agent }) => {
  const { t } = useTranslation('file');
  if (agent.name === null)
    return (
      <Tooltip title={t('creator.agent.unavailableDesc')}>
        <span {...stylex.props(styles.name, styles.unavailable)}>
          {t('creator.agent.unavailable')}
        </span>
      </Tooltip>
    );

  const name = agent.name || t('creator.agent.untitled');
  return (
    <>
      <AgentAvatar
        agentId={agent.id}
        avatar={agent.avatar}
        background={agent.backgroundColor ?? undefined}
        name={name}
        size={AVATAR_SIZE}
      />
      <span title={name} {...stylex.props(styles.name)}>
        {name}
      </span>
    </>
  );
});

AgentName.displayName = 'ResourceCreatorAgentName';

interface CreatorCellProps {
  agent?: ResourceCreatorAgent | null;
  column: CreatorColumn;
  isWorkspace: boolean;
  member?: CreatorMember | null;
}

/** One creator column of a resource row. */
const CreatorCell = memo<CreatorCellProps>(({ agent, column, isWorkspace, member }) => {
  const showAgent = column === 'agent' || !isWorkspace;

  let content = <span>-</span>;
  if (showAgent && agent) content = <AgentName agent={agent} />;
  else if (column === 'creator' && member?.name)
    content = (
      <>
        <UserAvatar avatar={member.avatar} name={member.name} size={AVATAR_SIZE} />
        <span title={member.name} {...stylex.props(styles.name)}>
          {member.name}
        </span>
      </>
    );

  return (
    <Flexbox horizontal align={'center'} gap={6} {...stylex.props(styles.cell)}>
      {content}
    </Flexbox>
  );
});

CreatorCell.displayName = 'ResourceCreatorCell';

export default CreatorCell;
