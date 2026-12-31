import type {
  FlowExecution,
  FlowMemberResult,
  FlowRun,
  FlowStepRun,
} from '@lobechat/builtin-tool-group-management';
import type { ConversationContext } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { crewOf, replacedBy } from '../crew';
import FlowAvatar, { FLOW_USER_ID, FlowAvatars, useFlowPersonName } from '../FlowAvatar';
import { formatClock, formatSpend } from '../format';
import StepRail from '../StepRail';
import { useGroupPanelStore } from '../store';
import { useFlowMember } from '../useFlowMember';

const styles = stylex.create({
  activity: { flex: '1', minWidth: 0 },
  hit: {
    cursor: 'pointer',
    minWidth: 0,
    borderRadius: '6px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  // The names start where the title does, their hover reaches a little further.
  members: { marginBlockStart: '4px', marginInline: '-6px' },
  meta: {
    flex: 'none',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  name: { flex: 'none', maxWidth: '40%' },
  selected: { backgroundColor: cssVar.colorFillTertiary },
});

const Meta = memo<{ parts: (string | undefined)[] }>(({ parts }) => {
  const text = parts.filter(Boolean).join(' · ');
  // An empty one would still take up the gap before it.
  return text ? <span {...stylex.props(styles.meta)}>{text}</span> : null;
});
Meta.displayName = 'FlowStepMeta';

interface MemberRowProps {
  active: boolean;
  attempt?: number;
  context: ConversationContext;
  execution: FlowExecution;
  member: FlowMemberResult;
  now: number;
  run: FlowRun;
}

const MemberRow = memo<MemberRowProps>((props) => {
  const { active, attempt, context, execution, member, now, run } = props;
  const { t } = useTranslation('agentGroup');
  const getName = useFlowPersonName(context.groupId);
  const live = useFlowMember(context, member, { active, now });
  const openMember = useGroupPanelStore((s) => s.openMember);
  const selected = useGroupPanelStore(
    (s) => s.open && s.tab === 'timeline' && s.selectedMemberId === member.messageId,
  );

  const outcome = execution.verdict === 'fail' ? t('flow.member.sentBack') : undefined;
  const replaced = replacedBy(run, execution, member.agentId);
  const origin =
    replaced.length > 0
      ? t('flow.member.takesOver', {
          names: replaced.map(getName).join(t('flow.people.separator')),
        })
      : execution.retry && t('flow.member.again');
  const text = [
    attempt && t('flow.step.attempt', { count: attempt }),
    origin,
    outcome ?? live.activity,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Flexbox
      horizontal
      align={'center'}
      data-testid={'flow-member'}
      gap={8}
      paddingBlock={4}
      paddingInline={6}
      onClick={(event) => {
        event.stopPropagation();
        openMember(member.messageId);
      }}
      {...stylex.props(styles.hit, selected && styles.selected)}
    >
      <FlowAvatar
        agentId={member.agentId}
        animated={active && member.status === 'pending'}
        groupId={context.groupId}
      />
      <Text ellipsis {...stylex.props(styles.name)}>
        {getName(member.agentId)}
      </Text>
      <Text
        ellipsis
        type={member.status === 'error' ? 'danger' : 'secondary'}
        {...stylex.props(styles.activity)}
      >
        {text}
      </Text>
      <Meta parts={[formatClock(live.duration), formatSpend(live.cost)]} />
    </Flexbox>
  );
});

MemberRow.displayName = 'FlowMemberRow';

interface StepRowProps {
  context: ConversationContext;
  /** Show who did what, also for a step that is over. */
  expanded?: boolean;
  isCurrent: boolean;
  isLast: boolean;
  item: FlowStepRun;
  now: number;
  number: number;
  run: FlowRun;
}

const StepRow = memo<StepRowProps>(
  ({ context, expanded, isCurrent, isLast, item, now, number, run }) => {
    const { t } = useTranslation('agentGroup');
    const openOutput = useGroupPanelStore((s) => s.openOutput);
    const openStep = useGroupPanelStore((s) => s.openStep);
    const { step } = item;
    const active = run.status === 'running' && isCurrent;

    const isAgents = step.type === 'agents';
    const started = item.executions.length > 0;
    const showMembers =
      isAgents &&
      started &&
      item.status !== 'pending' &&
      (expanded || ['error', 'rejected', 'running', 'stopped'].includes(item.status));
    const done = item.members.filter((member) => member.status === 'completed').length;
    const people =
      step.type === 'confirm'
        ? [FLOW_USER_ID]
        : step.type === 'leader'
          ? [context.agentId]
          : crewOf(item);
    // One round back is enough to compare with; the panel keeps all of them.
    const shown = expanded
      ? item.executions
      : item.executions.filter((execution) => execution.attempt >= item.attempts - 1);
    const redone = item.executions.filter((execution) => execution.attempt > 1 && !execution.retry);

    const backToIndex = run.steps.findIndex((other) => other.step.id === step.onFail?.backTo);
    const note =
      item.status === 'pending' && backToIndex >= 0
        ? t('flow.step.backTo', { number: backToIndex + 1 })
        : item.status === 'waiting'
          ? t('flow.step.waitingFree')
          : undefined;

    const meta =
      showMembers && step.agentIds && step.agentIds.length > 1 && item.status !== 'completed'
        ? [t('flow.step.progress', { done, total: item.members.length })]
        : started && step.type !== 'confirm' && item.status !== 'pending'
          ? [
              item.rejections > 0
                ? t('flow.step.rejections', { count: item.rejections })
                : redone.length > 0
                  ? t('flow.step.redone', { count: redone.length })
                  : undefined,
              formatClock(item.duration),
              formatSpend(item.cost),
            ]
          : [];

    const open = () => {
      const result = item.members.findLast((member) => member.status === 'completed');
      if (result) openOutput(result.messageId);
      else openStep(step.id);
    };

    return (
      <StepRail
        data-status={item.status}
        data-testid={'flow-step'}
        link={isLast ? undefined : 'next'}
        number={number}
        status={active && run.awaitsApproval ? 'waiting' : item.status}
        onClick={open}
      >
        <Flexbox horizontal align={'center'} gap={10}>
          <Text
            ellipsis
            type={item.status === 'pending' || item.status === 'skipped' ? 'secondary' : undefined}
            weight={item.status === 'pending' || item.status === 'skipped' ? undefined : 500}
          >
            {step.title}
          </Text>
          {showMembers && item.status === 'running' && (step.agentIds?.length ?? 0) > 1 && (
            <Meta parts={[t('flow.step.parallel')]} />
          )}
          {note && <Meta parts={[note]} />}
          <Flexbox flex={1} />
          {!showMembers && <FlowAvatars agentIds={people} groupId={context.groupId} size={18} />}
          <Meta parts={meta} />
        </Flexbox>
        {showMembers && (
          <Flexbox {...stylex.props(styles.members)}>
            {shown.flatMap((execution) =>
              execution.members.map((member) => (
                <MemberRow
                  active={active}
                  attempt={item.attempts > 1 ? execution.attempt : undefined}
                  context={context}
                  execution={execution}
                  key={`${execution.id}-${member.agentId}`}
                  member={member}
                  now={now}
                  run={run}
                />
              )),
            )}
          </Flexbox>
        )}
      </StepRail>
    );
  },
);

StepRow.displayName = 'FlowStepRow';

export default StepRow;
