import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock,
  LoaderCircle,
  type LucideIcon,
} from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import type { TaskListItem } from '@/store/task/slices/list/initialState';

import type { TaskItemRouteScope } from '../features/AgentTaskItem';
import { taskDetailPath } from '../shared/taskDetailPath';
import { useTaskListOriginState } from '../shared/taskListOrigin';
import type { TaskCalendarEntry } from './calendarModel';
import type { CalendarDayRow, CalendarGroupStatus } from './dayRows';

const STATUS_VISUALS: Record<CalendarGroupStatus, { color: string; icon: LucideIcon }> = {
  failed: { color: cssVar.colorError, icon: CircleX },
  planned: { color: cssVar.colorTextQuaternary, icon: Clock },
  running: { color: cssVar.colorWarning, icon: LoaderCircle },
  skipped: { color: cssVar.colorTextQuaternary, icon: CircleMinus },
  succeeded: { color: cssVar.colorSuccess, icon: CircleCheck },
};

const STATUS_LABEL_KEYS = {
  failed: 'taskList.calendar.status.failed',
  planned: 'taskList.calendar.status.planned',
  running: 'taskList.calendar.status.running',
  skipped: 'taskList.calendar.status.skipped',
  succeeded: 'taskList.calendar.status.succeeded',
} as const satisfies Record<CalendarGroupStatus, string>;

const entryStatus = (entry: TaskCalendarEntry): CalendarGroupStatus =>
  entry.kind === 'run' ? entry.outcome : entry.kind;

const taskName = (task: TaskListItem) => task.name?.trim() || task.identifier;

const styles = stylex.create({
  count: {
    color: cssVar.colorTextTertiary,
    flex: 'none',
    fontSize: 11,
    fontVariantNumeric: 'tabular-nums',
  },
  countFailed: {
    color: cssVar.colorError,
  },
  head: {
    alignItems: 'center',
    display: 'flex',
    gap: 4,
    minWidth: 0,
  },
  name: {
    color: cssVar.colorTextSecondary,
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: 'auto',
    fontSize: 12,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  nameFrequent: {
    color: cssVar.colorTextTertiary,
  },
  nameNotable: {
    color: cssVar.colorText,
    fontWeight: 500,
  },
  // The short note a run left, set like a hand-written margin note.
  note: {
    color: cssVar.colorTextSecondary,
    fontFamily:
      "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', 'Kaiti SC', STKaiti, KaiTi, cursive",
    fontSize: 12,
    fontStyle: 'italic',
    lineHeight: 1.4,
    overflow: 'hidden',
    paddingInlineStart: 16,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // A borderless line: the cell already frames it, so only a hover fill shows it is clickable.
  row: {
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    borderRadius: 4,
    borderStyle: 'none',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    font: 'inherit',
    gap: 2,
    minWidth: 0,
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    paddingBlock: 2,
    paddingInline: 4,
    textAlign: 'start',
    transition: 'background-color 150ms ease-out',
    width: '100%',
  },
  // A rare task's run: a filled block, the strongest weight a line gets.
  rowNotable: {
    backgroundColor: { 'default': cssVar.colorFillQuaternary, ':hover': cssVar.colorFillTertiary },
    paddingBlock: 4,
    paddingInline: 6,
  },
  rowNotableFailed: {
    backgroundColor: { 'default': cssVar.colorErrorBg, ':hover': cssVar.colorErrorBgHover },
  },
  time: {
    color: cssVar.colorTextTertiary,
    flex: 'none',
    fontSize: 11,
    fontVariantNumeric: 'tabular-nums',
  },
});

const useOpenTask = (routeScope: TaskItemRouteScope) => {
  const navigate = useWorkspaceAwareNavigate();
  const taskListOriginState = useTaskListOriginState();
  return useCallback(
    (task: TaskListItem) =>
      navigate(
        taskDetailPath(
          task.identifier,
          routeScope === 'agent' ? (task.assigneeAgentId ?? undefined) : undefined,
          task.name,
        ),
        { state: taskListOriginState },
      ),
    [navigate, routeScope, taskListOriginState],
  );
};

interface CalendarEntryCardProps {
  /** `notable` shows the run's note on a filled block; `routine` is one quiet line. */
  cadence: 'notable' | 'routine';
  entry: TaskCalendarEntry;
  routeScope: TaskItemRouteScope;
}

/**
 * One past or planned run on the calendar: when, what and how it went. A past
 * run opens its own conversation; a planned one opens the task.
 */
export const CalendarEntryCard = memo<CalendarEntryCardProps>(({ cadence, entry, routeScope }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const openTask = useOpenTask(routeScope);
  const { task } = entry;
  const status = entryStatus(entry);
  const visual = STATUS_VISUALS[status];
  const statusLabel = t(STATUS_LABEL_KEYS[status]);
  // A past run belongs to the agent that ran it, which a reassignment since
  // then does not change.
  const runAgentId = entry.kind === 'run' ? (entry.run.agentId ?? task.assigneeAgentId) : null;
  const name = taskName(task);
  const time = dayjs(entry.at).format('HH:mm');
  const note = entry.kind === 'run' ? entry.run.note : null;
  const runTopicId = entry.kind === 'run' ? entry.run.topicId : null;
  const notable = cadence === 'notable';

  const handleClick = useCallback(() => {
    if (runTopicId && runAgentId) {
      navigate(AGENT_CHAT_TOPIC_URL(runAgentId, runTopicId));
      return;
    }
    openTask(task);
  }, [navigate, openTask, runAgentId, runTopicId, task]);

  const label = t('taskList.calendar.cardLabel', { name, status: statusLabel, time });

  return (
    <Tooltip title={note ? `${label}\n${note}` : label}>
      <button
        aria-label={label}
        data-cadence={cadence}
        data-entry-kind={entry.kind}
        type={'button'}
        {...stylex.props(
          styles.row,
          notable && styles.rowNotable,
          notable && status === 'failed' && styles.rowNotableFailed,
        )}
        onClick={handleClick}
      >
        <span {...stylex.props(styles.head)}>
          <Icon color={visual.color} icon={visual.icon} size={12} spin={status === 'running'} />
          <span {...stylex.props(styles.time)}>{time}</span>
          <span {...stylex.props(styles.name, notable && styles.nameNotable)}>{name}</span>
        </span>
        {notable && note && <span {...stylex.props(styles.note)}>{note}</span>}
      </button>
    </Tooltip>
  );
});

CalendarEntryCard.displayName = 'TaskCalendarEntryCard';

interface CalendarGroupRowProps {
  routeScope: TaskItemRouteScope;
  row: Extract<CalendarDayRow, { kind: 'group' }>;
}

/**
 * A frequent task's runs on one day, folded into a single line with the run
 * count and the outcome most worth a look. It opens the task, whose history
 * lists each run.
 */
export const CalendarGroupRow = memo<CalendarGroupRowProps>(({ row, routeScope }) => {
  const { t } = useTranslation('chat');
  const openTask = useOpenTask(routeScope);
  const visual = STATUS_VISUALS[row.status];
  const name = taskName(row.task);
  const count = row.entries.length;
  const label =
    row.failed > 0
      ? t('taskList.calendar.groupLabelFailed', { count, failed: row.failed, name })
      : t('taskList.calendar.groupLabel', {
          count,
          name,
          status: t(STATUS_LABEL_KEYS[row.status]),
        });

  return (
    <Tooltip title={label}>
      <button
        aria-label={label}
        data-cadence={'frequent'}
        type={'button'}
        {...stylex.props(styles.row)}
        onClick={() => openTask(row.task)}
      >
        <span {...stylex.props(styles.head)}>
          <Icon color={visual.color} icon={visual.icon} size={12} spin={row.status === 'running'} />
          <span {...stylex.props(styles.name, styles.nameFrequent)}>{name}</span>
          <span {...stylex.props(styles.count, row.failed > 0 && styles.countFailed)}>
            {row.failed > 0 ? `${row.failed}/${count}` : `×${count}`}
          </span>
        </span>
      </button>
    </Tooltip>
  );
});

CalendarGroupRow.displayName = 'TaskCalendarGroupRow';
