import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import { Tag, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { formatClock } from './format';

const styles = stylex.create({ clock: { flex: 'none', fontVariantNumeric: 'tabular-nums' } });

interface MemberStatusProps {
  agentId: string;
  isLeader?: boolean;
  run?: FlowRun;
}

/** What a member is doing in the current run, for a row of the member list. */
const MemberStatus = memo<MemberStatusProps>(({ agentId, isLeader, run }) => {
  const { t } = useTranslation('chat');
  if (!run || run.status === 'completed' || run.status === 'stopped') return null;

  if (isLeader)
    return run.status === 'waiting' ? (
      <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
        {t('groupSidebar.members.waitsForYou')}
      </Text>
    ) : null;

  // Only the step the run stands at: what came before is done and needs no mark.
  const execution = run.executions.at(-1);
  const member = execution?.members.find((item) => item.agentId === agentId);
  if (!execution || !member) return null;

  if (member.status === 'error')
    return (
      <Tag color={'red'} size={'small'}>
        {t('groupSidebar.members.stuck')}
      </Tag>
    );

  if (run.status !== 'running' || member.status !== 'pending') return null;
  return (
    <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
      {formatClock(Date.now() - (member.startedAt ?? execution.startedAt))}
    </Text>
  );
});

MemberStatus.displayName = 'GroupMemberStatus';

export default MemberStatus;
