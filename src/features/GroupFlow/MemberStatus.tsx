import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import { Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { formatClock } from './format';
import { FlowStateIcon } from './StepStatusIcon';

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
      <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
        <FlowStateIcon state={'waiting'} />
        <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
          {t('groupSidebar.members.waitsForYou')}
        </Text>
      </Flexbox>
    ) : null;

  // Only the step the run stands at: what came before is done and needs no mark.
  const execution = run.executions.at(-1);
  const member = execution?.members.find((item) => item.agentId === agentId);
  if (!execution || !member) return null;

  if (member.status === 'error')
    return (
      <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
        <FlowStateIcon state={'error'} />
        <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
          {t('groupSidebar.members.stuck')}
        </Text>
      </Flexbox>
    );

  if (run.status !== 'running' || member.status !== 'pending') return null;
  if (member.awaitsApproval)
    return (
      <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
        <FlowStateIcon state={'waiting'} />
        <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
          {t('groupSidebar.members.waitsForYou')}
        </Text>
      </Flexbox>
    );
  return (
    <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
      <FlowStateIcon state={'running'} />
      <Text fontSize={12} type={'secondary'} {...stylex.props(styles.clock)}>
        {formatClock(Date.now() - (member.startedAt ?? execution.startedAt))}
      </Text>
    </Flexbox>
  );
});

MemberStatus.displayName = 'GroupMemberStatus';

export default MemberStatus;
