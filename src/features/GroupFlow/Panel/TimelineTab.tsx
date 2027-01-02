import type {
  FlowExecution,
  FlowMemberResult,
  FlowRun,
  FlowStepRun,
} from '@lobechat/builtin-tool-group-management';
import type { ConversationContext } from '@lobechat/types';
import { Empty, Flexbox, Select, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChartNoAxesGanttIcon } from 'lucide-react';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import FlowAvatar, { FLOW_USER_ID, useFlowPersonName } from '../FlowAvatar';
import { formatClock, formatSpend } from '../format';
import { FlowStateIcon, runStateOf } from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import { type FlowRuns, useNow } from '../useFlowRuns';
import MemberDetail from './MemberDetail';

const LABEL_WIDTH = 104;
const TIME_WIDTH = 44;

const styles = stylex.create({
  axis: {
    paddingInlineEnd: `${TIME_WIDTH + 12}px`,
    paddingInlineStart: `${LABEL_WIDTH + 12}px`,
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextQuaternary,
  },
  bar: { position: 'absolute', insetBlock: '6px', borderRadius: '3px' },
  barPlace: (left: string, width: string) => ({ insetInlineStart: left, width, minWidth: '3px' }),
  done: { backgroundColor: cssVar.colorTextQuaternary },
  error: { backgroundColor: cssVar.colorError },
  label: { flex: 'none', width: `${LABEL_WIDTH}px`, minWidth: 0 },
  mark: { backgroundColor: cssVar.colorErrorBorder },
  row: {
    cursor: 'pointer',
    height: '24px',
    paddingInline: '4px',
    borderRadius: '6px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  running: { backgroundColor: cssVar.colorWarning },
  selected: { backgroundColor: cssVar.colorFillTertiary },
  stat: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    fontSize: '16px',
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 500,
    whiteSpace: 'nowrap',
  },
  time: {
    flex: 'none',
    width: `${TIME_WIDTH}px`,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
    textAlign: 'end',
  },
  track: { position: 'relative', flex: '1', height: '100%' },
  trackLine: {
    position: 'absolute',
    insetBlockStart: '50%',
    insetInline: 0,
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'dashed',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
});

const Stat = memo<{ icon?: ReactNode; label: string; value: string }>(({ icon, label, value }) => (
  <Flexbox flex={1} gap={2}>
    <Text fontSize={12} type={'secondary'}>
      {label}
    </Text>
    <span {...stylex.props(styles.stat)}>
      {icon}
      {value}
    </span>
  </Flexbox>
));
Stat.displayName = 'TimelineStat';

interface Bar {
  execution: FlowExecution;
  length: number;
  member: FlowMemberResult;
  offset: number;
}

interface TimelineRow {
  agentId: string;
  bars: Bar[];
  item: FlowStepRun;
  key: string;
  label: string;
}

/**
 * Steps run one after the other, so the axis is working time: waiting for the
 * user takes no room, just as it does not count.
 */
const buildRows = (
  run: FlowRun,
  leaderId: string,
  getName: (agentId: string) => string,
  now: number,
): TimelineRow[] => {
  const offsets = new Map<string, number>();
  let elapsed = 0;
  for (const execution of run.executions) {
    offsets.set(execution.id, elapsed);
    const step = run.steps.find((item) => item.step.id === execution.stepId)?.step;
    if (step?.type === 'confirm') continue;
    elapsed += Math.max(
      0,
      (execution.endedAt ?? (run.status === 'running' ? now : execution.startedAt)) -
        execution.startedAt,
    );
  }

  return run.steps.flatMap((item) => {
    const { step } = item;
    const people =
      step.type === 'agents'
        ? [
            ...new Set([
              ...(step.agentIds ?? []),
              ...item.executions.flatMap((execution) => execution.agentIds),
            ]),
          ]
        : [step.type === 'confirm' ? FLOW_USER_ID : leaderId];

    return people.map((agentId) => ({
      agentId,
      bars: item.executions.flatMap((execution) =>
        execution.members
          .filter((member) => step.type !== 'agents' || member.agentId === agentId)
          .map((member) => {
            const start = member.startedAt ?? execution.startedAt;
            const end =
              member.endedAt ?? (run.status === 'running' ? now : (execution.endedAt ?? start));
            return {
              execution,
              length: Math.max(0, end - start),
              member,
              offset: offsets.get(execution.id)! + Math.max(0, start - execution.startedAt),
            };
          }),
      ),
      item,
      key: `${step.id}-${agentId}`,
      label: people.length > 1 ? getName(agentId) : step.title,
    }));
  });
};

const TimelineTab = memo<{ context: ConversationContext; flowRuns: FlowRuns }>(
  ({ context, flowRuns }) => {
    const { t } = useTranslation('agentGroup');
    const getName = useFlowPersonName(context.groupId);
    const selectedId = useGroupPanelStore((s) => s.selectedMemberId);
    const openMember = useGroupPanelStore((s) => s.openMember);
    const [pickedRun, setPickedRun] = useState<string>();
    const { latest, runs } = flowRuns;
    const run =
      runs.find((item) => item.id === pickedRun) ??
      runs.findLast((item) =>
        item.executions.some((execution) =>
          execution.members.some((member) => member.messageId === selectedId),
        ),
      ) ??
      latest;
    const now = useNow(run?.status === 'running');

    const rows = useMemo(
      () => (run ? buildRows(run, context.agentId, getName, now) : []),
      [context.agentId, getName, now, run],
    );

    if (!run)
      return (
        <Empty
          description={t('timeline.empty')}
          icon={ChartNoAxesGanttIcon}
          style={{ padding: 24 }}
        />
      );

    const total = Math.max(
      1,
      run.duration,
      ...rows.flatMap((row) => row.bars.map((bar) => bar.offset + bar.length)),
    );
    const bars = rows.flatMap((row) => row.bars.map((bar) => ({ ...bar, item: row.item })));
    const current =
      bars.find((bar) => bar.member.messageId === selectedId) ??
      bars.find((bar) => bar.member.status === 'error') ??
      bars.findLast((bar) => bar.member.status === 'pending') ??
      bars.at(-1);
    const done = run.steps.filter((item) => ['completed', 'skipped'].includes(item.status)).length;
    const isPlaced = run.status === 'waiting' && run.hold;

    return (
      <Flexbox data-testid={'flow-timeline'}>
        <Flexbox gap={16} padding={16}>
          {runs.length > 1 && (
            <Select
              aria-label={t('timeline.pickRun')}
              size={'small'}
              value={run.id}
              options={runs
                .map((item, index) => ({
                  label: item.onlyStepId
                    ? t('timeline.trial', { count: index + 1, title: item.steps[0]?.step.title })
                    : t('timeline.run', { count: index + 1 }),
                  value: item.id,
                }))
                .reverse()}
              onChange={(value) => setPickedRun(value as string)}
            />
          )}
          <Flexbox horizontal gap={12}>
            <Stat label={t('timeline.elapsed')} value={formatClock(run.duration)} />
            <Stat label={t('timeline.spent')} value={formatSpend(run.cost) ?? '$0'} />
            {isPlaced ? (
              <Stat
                icon={<FlowStateIcon state={runStateOf(run)} />}
                label={t('timeline.status')}
                value={t(`flow.run.hold.${run.hold!}`)}
              />
            ) : (
              <Stat label={t('timeline.steps')} value={`${done} / ${run.steps.length}`} />
            )}
          </Flexbox>
          <Flexbox>
            <Flexbox horizontal justify={'space-between'} {...stylex.props(styles.axis)}>
              <span>0:00</span>
              <span>{formatClock(total / 2)}</span>
              <span>{formatClock(total)}</span>
            </Flexbox>
            {rows.map((row) => {
              const isSelected = row.bars.some(
                (bar) => bar === current || bar.member.messageId === current?.member.messageId,
              );
              const length = row.bars.reduce((sum, bar) => sum + bar.length, 0);
              return (
                <Flexbox
                  horizontal
                  align={'center'}
                  data-testid={'flow-timeline-row'}
                  gap={8}
                  key={row.key}
                  onClick={() => {
                    const bar = row.bars.at(-1);
                    if (bar) openMember(bar.member.messageId);
                  }}
                  {...stylex.props(styles.row, isSelected && styles.selected)}
                >
                  <Flexbox horizontal align={'center'} gap={6} {...stylex.props(styles.label)}>
                    <FlowAvatar agentId={row.agentId} groupId={context.groupId} size={16} />
                    <Text ellipsis fontSize={12} type={row.bars.length ? undefined : 'secondary'}>
                      {row.label}
                    </Text>
                  </Flexbox>
                  <div {...stylex.props(styles.track)}>
                    <div {...stylex.props(styles.trackLine)} />
                    {row.bars.map((bar) => (
                      <div
                        key={`${bar.execution.id}-${bar.member.agentId}`}
                        title={formatClock(bar.length)}
                        {...stylex.props(
                          styles.bar,
                          bar.member.status === 'error'
                            ? styles.error
                            : bar.execution.verdict === 'fail'
                              ? styles.mark
                              : bar.member.status === 'pending' && run.status === 'running'
                                ? styles.running
                                : styles.done,
                          styles.barPlace(
                            `${(bar.offset / total) * 100}%`,
                            `${(bar.length / total) * 100}%`,
                          ),
                        )}
                      />
                    ))}
                  </div>
                  <span {...stylex.props(styles.time)}>
                    {row.bars.length ? formatClock(length) : '—'}
                  </span>
                </Flexbox>
              );
            })}
          </Flexbox>
        </Flexbox>
        {current && (
          <MemberDetail
            context={context}
            execution={current.execution}
            item={current.item}
            key={current.member.messageId}
            member={current.member}
            now={now}
            number={run.steps.indexOf(current.item) + 1}
            run={run}
          />
        )}
      </Flexbox>
    );
  },
);

TimelineTab.displayName = 'GroupPanelTimeline';

export default TimelineTab;
