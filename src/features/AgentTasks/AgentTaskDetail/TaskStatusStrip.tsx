'use client';

import type { TaskStatus } from '@lobechat/types';
import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ClockIcon, ExternalLink, Stamp } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { densityVars } from '@/styles/densityVars';

import { getTaskStatusMeta } from '../features/taskStatusMeta';
import TaskStatusTag from '../features/TaskStatusTag';
import { resolveTaskStatusStripLead } from './resolveTaskStatusStripLead';
import TaskDetailRunPauseAction, { useNextRunCountdown } from './TaskDetailRunPauseAction';
import { useOpenAcceptanceInPanel } from './useOpenAcceptanceInPanel';
import { ACCEPTANCE_STATE_META, useTaskAcceptanceState } from './useTaskAcceptanceState';
import { useTaskAcceptanceWait } from './useTaskAcceptanceWait';

// The buttons stay beside the label while the column has room and wrap under
// it in narrow columns (Portal, beside the agent panel); the label keeps a
// minimum width so it never squeezes down to an ellipsis first.
const styles = stylex.create({
  actions: {
    alignItems: 'center',
    display: { 'default': 'flex', ':empty': 'none' },
    flexShrink: 0,
    flexWrap: 'wrap',
    gap: 8,
  },
  callout: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgContainerSecondary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexWrap: 'wrap',
    gap: densityTokens['--lobe-density-content-gap'],
    justifyContent: 'space-between',
    paddingBlock: 8,
    paddingInline: 12,
  },
  inline: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 10,
    paddingBlockStart: 2,
  },
  statusPill: {
    alignItems: 'center',
    color: cssVar.colorTextSecondary,
    display: 'inline-flex',
    gap: 6,
    minWidth: 0,
  },
  text: {
    flex: '1',
    minWidth: 160,
  },
});

/**
 * Where the task stands and what it needs from you, directly under the title.
 *
 * It carries the run / stop / schedule actions, and while a delivery waits on
 * the human it leads with the acceptance instead: that decision, not another
 * run, is what moves the task forward. The sidebar keeps the editable status.
 */
const TaskStatusStrip = memo(() => {
  const { t } = useTranslation('chat');
  const taskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const status = useTaskStore(taskDetailSelectors.activeTaskStatus) as TaskStatus | undefined;
  const scheduled = !!useTaskStore(taskDetailSelectors.activeTaskAutomationMode);
  const assigneeAgentId = useTaskStore(taskDetailSelectors.activeTaskAgentId);
  const assigneeUserId = useTaskStore(taskDetailSelectors.activeTaskAssigneeUserId);
  const canRun = useTaskStore(taskDetailSelectors.canRunActiveTask);
  const queued = !!useTaskStore(taskDetailSelectors.activeTaskQueuedRun);
  const acceptanceWait = useTaskAcceptanceWait();
  const acceptance = useTaskAcceptanceState();
  const countdown = useNextRunCountdown();
  const openAcceptanceInPanel = useOpenAcceptanceInPanel();
  const { iconSize } = useDensityTokens();

  if (!taskId) return null;

  const lead = resolveTaskStatusStripLead(status, !!acceptanceWait, acceptance?.state);
  const needsDecision = lead.kind === 'acceptance' && lead.needsDecision;

  let badge;
  let title: string;
  if (queued) {
    // The run on its way outranks how the last one ended.
    badge = <Icon color={cssVar.colorTextSecondary} icon={ClockIcon} size={iconSize} />;
    title = t('taskDetail.queuedRun.label');
  } else if (lead.kind === 'acceptance') {
    const meta = ACCEPTANCE_STATE_META[lead.state];
    badge = (
      <Icon
        color={meta.color}
        icon={meta.icon}
        size={iconSize}
        spin={'spin' in meta && meta.spin}
      />
    );
    title = t(`taskDetail.acceptanceState.${meta.labelKey}`);
  } else if (lead.kind === 'awaitingAcceptance') {
    badge = (
      <Icon color={ACCEPTANCE_STATE_META.awaitingReview.color} icon={Stamp} size={iconSize} />
    );
    title = t('taskDetail.status.awaitingAcceptance');
  } else {
    badge = (
      <TaskStatusTag
        disableDropdown
        scheduled={scheduled}
        size={iconSize}
        status={status}
        taskIdentifier={taskId}
      />
    );
    title = t(`taskDetail.${getTaskStatusMeta(status ?? 'backlog', scheduled).labelKey}` as never);
  }

  let subtitle: string | undefined;
  if (queued) {
    subtitle = t('taskDetail.queuedRun.hint');
  } else if (countdown) {
    subtitle =
      countdown.type === 'days'
        ? t('taskDetail.nextRunCountdownDays', countdown)
        : t('taskDetail.nextRunCountdown', countdown);
  } else if (canRun && !assigneeAgentId && !assigneeUserId) {
    subtitle = t('taskList.unassignedAgentHint');
  }

  if (needsDecision) {
    return (
      <div {...stylex.props(styles.callout)} role={'status'}>
        <Flexbox
          horizontal
          align={'center'}
          gap={densityVars.contentGap}
          {...stylex.props(styles.text)}
        >
          {badge}
          <Flexbox style={{ minWidth: 0 }}>
            <Text ellipsis weight={600}>
              {title}
            </Text>
            {subtitle && (
              <Text ellipsis fontSize={12} type={'secondary'}>
                {subtitle}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        <div {...stylex.props(styles.actions)}>
          <TaskDetailRunPauseAction emphasis={'default'} />
          {lead.kind === 'acceptance' && acceptance && (
            <Button
              icon={Stamp}
              variant={'primary'}
              onClick={() => openAcceptanceInPanel(acceptance.acceptanceId)}
            >
              {t('taskDetail.statusStrip.openAcceptance')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.inline)} role={'status'}>
      <div {...stylex.props(styles.actions)}>
        <TaskDetailRunPauseAction emphasis={'primary'} />
        {lead.kind === 'acceptance' && acceptance && (
          <Button
            icon={ExternalLink}
            variant={'outline'}
            onClick={() => openAcceptanceInPanel(acceptance.acceptanceId)}
          >
            {t('taskDetail.acceptance.openReport')}
          </Button>
        )}
      </div>
      <span {...stylex.props(styles.statusPill)}>
        {badge}
        <Text ellipsis fontSize={13} type={'secondary'} weight={500}>
          {title}
        </Text>
      </span>
      {subtitle && (
        <Text ellipsis fontSize={12} type={'secondary'}>
          · {subtitle}
        </Text>
      )}
    </div>
  );
});

TaskStatusStrip.displayName = 'TaskStatusStrip';

export default TaskStatusStrip;
