import type { TaskStatus } from '@lobechat/types';
import type { LucideIcon } from 'lucide-react';

import { TASK_STATUS_VISUALS } from '@/components/ExecutionStatus';

interface StatusMeta {
  color: string;
  icon: LucideIcon;
  label: string;
  labelKey: string;
}

export const STATUS_META: Record<TaskStatus, StatusMeta> = {
  backlog: { ...TASK_STATUS_VISUALS.backlog, label: 'Backlog', labelKey: 'status.backlog' },
  canceled: { ...TASK_STATUS_VISUALS.canceled, label: 'Canceled', labelKey: 'status.canceled' },
  completed: { ...TASK_STATUS_VISUALS.completed, label: 'Completed', labelKey: 'status.completed' },
  failed: { ...TASK_STATUS_VISUALS.failed, label: 'Failed', labelKey: 'status.failed' },
  paused: { ...TASK_STATUS_VISUALS.paused, label: 'Pending review', labelKey: 'status.paused' },
  running: { ...TASK_STATUS_VISUALS.running, label: 'Running', labelKey: 'status.running' },
  scheduled: { ...TASK_STATUS_VISUALS.scheduled, label: 'Scheduled', labelKey: 'status.scheduled' },
};

/**
 * A recurring task's `paused` status holds its schedule: no tick fires until
 * it is resumed, so it reads as "Paused". A one-off task stays "Pending review".
 */
const SCHEDULED_PAUSED_META: StatusMeta = {
  ...STATUS_META.paused,
  label: 'Paused',
  labelKey: 'status.pausedScheduled',
};

/** True when the task runs on a schedule or heartbeat. */
export const isScheduledTask = (task: { automationMode?: string | null }): boolean =>
  !!task.automationMode;

/**
 * The status meta to render for a task. Pass `scheduled` for a recurring task
 * (see {@link isScheduledTask}) so its `paused` status reads "Paused".
 */
export const getTaskStatusMeta = (status: TaskStatus, scheduled?: boolean): StatusMeta =>
  scheduled && status === 'paused' ? SCHEDULED_PAUSED_META : STATUS_META[status];

export const USER_SELECTABLE_STATUSES: TaskStatus[] = [
  'backlog',
  'paused',
  'completed',
  'canceled',
];
