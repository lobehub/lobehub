import type { TaskAutomationMode } from '@lobechat/types';
import {
  ActionIcon,
  Avatar,
  Button,
  Flexbox,
  Icon,
  InputNumber,
  Popover,
  Select,
  Switch,
  Tabs,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CalendarClockIcon, CalendarDays, Clock, RefreshCw, TimerIcon, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { usePermission } from '@/hooks/usePermission';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';
import { densityTokens } from '@/styles/density.stylex';

import {
  formatIntervalLabel,
  formatScheduleDescription,
  formatTimezoneName,
  nextHeartbeatFiring,
  nextScheduleFiring,
} from './scheduler/helpers';
import SchedulerForm, { type SchedulerFormChange } from './scheduler/SchedulerForm';

type IntervalUnit = 'hours' | 'minutes';

const MIN_MINUTES = 10;

const styles = stylex.create({
  fieldLabel: {
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  popover: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  preview: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderRadius: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface IntervalTabProps {
  currentInterval: number;
  disabled?: boolean;
  taskId?: string;
}

const IntervalTab = memo<IntervalTabProps>(({ currentInterval, disabled, taskId }) => {
  const { t } = useTranslation('chat');
  const updatePeriodicInterval = useTaskStore((s) => s.updatePeriodicInterval);

  const derived = useMemo(() => {
    if (!currentInterval || currentInterval === 0)
      return { displayValue: MIN_MINUTES, unit: 'minutes' as IntervalUnit };
    if (currentInterval >= 3600 && currentInterval % 3600 === 0)
      return { displayValue: currentInterval / 3600, unit: 'hours' as IntervalUnit };
    return {
      displayValue: Math.max(MIN_MINUTES, Math.round(currentInterval / 60)),
      unit: 'minutes' as IntervalUnit,
    };
  }, [currentInterval]);

  const [localUnit, setLocalUnit] = useState<IntervalUnit>(derived.unit);
  const [localValue, setLocalValue] = useState<number | undefined>(derived.displayValue);

  useEffect(() => {
    setLocalUnit(derived.unit);
    setLocalValue(derived.displayValue);
  }, [derived.unit, derived.displayValue]);

  const toSeconds = (val: number | null, u: IntervalUnit): number | null => {
    if (!val || val <= 0) return null;
    return u === 'hours' ? val * 3600 : val * 60;
  };

  const handleValueChange = useCallback(
    (val: number | string | null) => {
      let normalized: number | undefined;
      if (val === null || val === '') {
        normalized = undefined;
      } else if (typeof val === 'string') {
        const n = Number(val);
        normalized = Number.isNaN(n) ? undefined : n;
      } else {
        normalized = val;
      }
      setLocalValue(normalized);
      if (disabled) return;
      if (!taskId) return;
      const seconds = toSeconds(normalized ?? null, localUnit);
      updatePeriodicInterval(taskId, seconds);
    },
    [disabled, taskId, localUnit, updatePeriodicInterval],
  );

  const handleUnitChange = useCallback(
    (u: IntervalUnit) => {
      setLocalUnit(u);
      if (disabled) return;
      if (!taskId || !localValue) return;
      const clamped = u === 'minutes' ? Math.max(MIN_MINUTES, localValue) : localValue;
      if (clamped !== localValue) setLocalValue(clamped);
      const seconds = toSeconds(clamped, u);
      updatePeriodicInterval(taskId, seconds);
    },
    [disabled, taskId, localValue, updatePeriodicInterval],
  );

  return (
    <Flexbox gap={6}>
      <Text className={stylex.props(styles.fieldLabel).className}>
        {t('taskSchedule.intervalLabel')}
      </Text>
      <Flexbox horizontal align="center" gap={8}>
        <Text type="secondary">{t('taskSchedule.every')}</Text>
        <InputNumber
          disabled={disabled}
          min={localUnit === 'minutes' ? MIN_MINUTES : 1}
          placeholder={localUnit === 'minutes' ? String(MIN_MINUTES) : '1'}
          style={{ width: 100 }}
          value={localValue}
          variant="filled"
          onChange={handleValueChange}
        />
        <Select
          disabled={disabled}
          style={{ flex: 1 }}
          value={localUnit}
          variant="filled"
          options={[
            { label: t('taskSchedule.minutes'), value: 'minutes' },
            { label: t('taskSchedule.hours'), value: 'hours' },
          ]}
          onChange={handleUnitChange}
        />
        <Text type="secondary">{t('taskSchedule.intervalSuffix')}</Text>
      </Flexbox>
    </Flexbox>
  );
});

interface SchedulerTabProps {
  disabled?: boolean;
  taskId?: string;
}

const SchedulerTab = memo<SchedulerTabProps>(({ disabled, taskId }) => {
  const updateSchedule = useTaskStore((s) => s.updateSchedule);
  const pattern = useTaskStore(taskDetailSelectors.activeTaskSchedulePattern);
  const timezone = useTaskStore(taskDetailSelectors.activeTaskScheduleTimezone);
  const maxExecutions = useTaskStore(taskDetailSelectors.activeTaskScheduleMaxExecutions);
  const notifyOnSuccess = useTaskStore(taskDetailSelectors.activeTaskScheduleNotifyOnSuccess);
  const updateScheduleNotifyOnSuccess = useTaskStore((s) => s.updateScheduleNotifyOnSuccess);

  const handleChange = useCallback(
    (change: SchedulerFormChange) => {
      if (disabled) return;
      if (!taskId) return;
      updateSchedule(taskId, change);
    },
    [disabled, taskId, updateSchedule],
  );

  const handleNotifyOnSuccessChange = useCallback(
    (enabled: boolean) => {
      if (disabled) return;
      if (!taskId) return;
      updateScheduleNotifyOnSuccess(taskId, enabled);
    },
    [disabled, taskId, updateScheduleNotifyOnSuccess],
  );

  return (
    <SchedulerForm
      key={taskId}
      maxExecutions={maxExecutions}
      notifyOnSuccess={notifyOnSuccess}
      pattern={pattern}
      timezone={timezone}
      onChange={handleChange}
      onNotifyOnSuccessChange={handleNotifyOnSuccessChange}
    />
  );
});

interface TaskScheduleConfigProps {
  children?: ReactNode;
  currentInterval?: number;
  taskId?: string;
}

const TaskScheduleConfig = memo(function TaskScheduleConfig({
  children,
  currentInterval,
  taskId,
}: TaskScheduleConfigProps) {
  const { t, i18n } = useTranslation('chat');
  const { allowed: canEditTask, reason } = usePermission('create_content');
  // An archived task stays idle; scheduling needs it restored first.
  const isArchived = !!useTaskStore(taskDetailSelectors.activeTaskArchivedAt);
  const activeTaskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const activeTaskInterval = useTaskStore(taskDetailSelectors.activeTaskPeriodicInterval);
  const automationMode = useTaskStore(taskDetailSelectors.activeTaskAutomationMode);
  const setAutomationMode = useTaskStore((s) => s.setAutomationMode);
  const updateTaskStatus = useTaskStore((s) => s.updateTaskStatus);
  const status = useTaskStore(taskDetailSelectors.activeTaskStatus);
  const detail = useTaskStore(taskDetailSelectors.activeTaskDetail);
  const schedulePattern = useTaskStore(taskDetailSelectors.activeTaskSchedulePattern);
  const scheduleTimezone = useTaskStore(taskDetailSelectors.activeTaskScheduleTimezone);

  const finalTaskId = taskId ?? activeTaskId;
  const finalCurrentInterval = currentInterval ?? activeTaskInterval;

  const enabled = !!automationMode;
  const [isStartingSchedule, setIsStartingSchedule] = useState(false);
  const canStartSchedule =
    ((automationMode === 'schedule' && !!schedulePattern) ||
      (automationMode === 'heartbeat' && finalCurrentInterval > 0)) &&
    !!finalTaskId &&
    status !== 'scheduled' &&
    status !== 'running';

  const summary = useMemo<{ primary: string; secondary?: string } | null>(() => {
    if (automationMode === 'heartbeat' && finalCurrentInterval > 0) {
      return {
        primary: t('taskSchedule.summary.heartbeat', {
          interval: formatIntervalLabel(finalCurrentInterval, t),
        }),
      };
    }
    if (automationMode === 'schedule' && schedulePattern) {
      return {
        primary: formatScheduleDescription(schedulePattern, t),
        secondary: scheduleTimezone
          ? formatTimezoneName(scheduleTimezone, i18n.language)
          : undefined,
      };
    }
    return null;
  }, [automationMode, finalCurrentInterval, schedulePattern, scheduleTimezone, t, i18n.language]);

  const nextRun = useMemo(() => {
    if (!enabled) return null;
    if (automationMode === 'heartbeat') {
      return nextHeartbeatFiring(
        detail?.heartbeat?.scheduledAt ?? detail?.heartbeat?.lastAt,
        finalCurrentInterval,
      );
    }
    if (automationMode === 'schedule' && schedulePattern) {
      return nextScheduleFiring(schedulePattern, scheduleTimezone);
    }
    return null;
  }, [
    automationMode,
    detail?.heartbeat?.lastAt,
    detail?.heartbeat?.scheduledAt,
    enabled,
    finalCurrentInterval,
    schedulePattern,
    scheduleTimezone,
  ]);

  const nextRunText = useMemo(() => {
    if (!nextRun) return null;
    return dayjs(nextRun.toDate()).format(t('taskSchedule.nextRun.format'));
  }, [nextRun, t]);

  const handleEnableChange = useCallback(
    (checked: boolean) => {
      if (!canEditTask) return;
      if (!finalTaskId) return;
      // Schedule (cron) is the more common, predictable choice; users who want
      // a fixed interval can switch to the heartbeat tab from there.
      setAutomationMode(finalTaskId, checked ? 'schedule' : null);
    },
    [canEditTask, finalTaskId, setAutomationMode],
  );

  const handleModeChange = useCallback(
    (value: string) => {
      if (!canEditTask) return;
      if (!finalTaskId) return;
      setAutomationMode(finalTaskId, value as TaskAutomationMode);
    },
    [canEditTask, finalTaskId, setAutomationMode],
  );

  const handleStartScheduling = useCallback(async () => {
    if (!canEditTask) return;
    if (!finalTaskId) return;
    setIsStartingSchedule(true);
    try {
      await updateTaskStatus(finalTaskId, 'scheduled');
    } finally {
      setIsStartingSchedule(false);
    }
  }, [canEditTask, finalTaskId, updateTaskStatus]);

  const handleTriggerClick = useCallback(
    (e: { stopPropagation: () => void }) => {
      e.stopPropagation();
      if (canEditTask && isArchived) toast.info(t('taskList.contextMenu.scheduleArchivedBlocked'));
    },
    [canEditTask, isArchived, t],
  );

  const content = (
    <Flexbox gap={16} style={{ padding: 4, width: 440 }} onClick={(e) => e.stopPropagation()}>
      <Flexbox horizontal align="center" gap={12}>
        <Avatar
          avatar={<Icon color={cssVar.colorSuccess} icon={Zap} size={ICON_SIZE.xl} />}
          background={cssVar.colorSuccessBg}
          shape="square"
          size={40}
        />
        <Flexbox flex={1} gap={2}>
          <Text weight={500}>{t('taskSchedule.heading')}</Text>
          <Text style={{ color: cssVar.colorTextSecondary, fontSize: 12 }}>
            {summary?.primary ?? t('taskSchedule.summary.disabled')}
          </Text>
          {summary?.secondary && (
            <Text style={{ color: cssVar.colorTextDescription, fontSize: 11 }}>
              {summary.secondary}
            </Text>
          )}
        </Flexbox>
        <Switch checked={enabled} disabled={!canEditTask} onChange={handleEnableChange} />
      </Flexbox>

      {enabled && nextRunText && (
        <Flexbox
          horizontal
          align="center"
          className={stylex.props(styles.preview).className}
          gap={10}
        >
          <Icon color={cssVar.colorTextDescription} icon={Clock} />
          <Text style={{ color: cssVar.colorTextSecondary }}>{t('taskSchedule.nextRun')}</Text>
          <Text style={{ flex: 1, textAlign: 'right' }} weight={500}>
            {nextRunText}
          </Text>
        </Flexbox>
      )}

      {enabled && (
        <>
          <Tabs
            activeKey={automationMode ?? 'heartbeat'}
            items={[
              {
                disabled: !canEditTask,
                key: 'schedule',
                label: (
                  <Flexbox horizontal align="center" gap={6} justify="center">
                    <Icon icon={CalendarDays} />
                    <span>{t('taskSchedule.schedulerTab')}</span>
                  </Flexbox>
                ),
              },
              {
                disabled: !canEditTask,
                key: 'heartbeat',
                label: (
                  <Flexbox horizontal align="center" gap={6} justify="center">
                    <Icon icon={RefreshCw} />
                    <span>{t('taskSchedule.intervalTab')}</span>
                  </Flexbox>
                ),
              },
            ]}
            styles={{
              list: { display: 'flex', width: '100%' },
              tab: { flex: 1 },
            }}
            onChange={handleModeChange}
          />
          {automationMode === 'heartbeat' && (
            <IntervalTab
              currentInterval={finalCurrentInterval}
              disabled={!canEditTask}
              taskId={finalTaskId}
            />
          )}
          {automationMode === 'schedule' && (
            <SchedulerTab disabled={!canEditTask} taskId={finalTaskId} />
          )}
          {canStartSchedule && (
            <Button
              block
              disabled={!canEditTask}
              icon={CalendarClockIcon}
              loading={isStartingSchedule}
              variant="primary"
              onClick={handleStartScheduling}
            >
              {t('taskSchedule.startScheduling')}
            </Button>
          )}
        </>
      )}
    </Flexbox>
  );

  return (
    <Popover
      className={stylex.props(styles.popover).className}
      content={content}
      disabled={!canEditTask || isArchived}
      placement="bottomRight"
      trigger="click"
    >
      {children ? (
        <div
          role={'presentation'}
          title={canEditTask ? undefined : reason}
          onClick={handleTriggerClick}
        >
          {children}
        </div>
      ) : (
        <ActionIcon
          disabled={!canEditTask}
          icon={TimerIcon}
          size="small"
          title={t('taskSchedule.title')}
          onClick={handleTriggerClick}
        />
      )}
    </Popover>
  );
});

export default TaskScheduleConfig;
