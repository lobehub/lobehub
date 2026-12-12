import type { TaskStatus } from '@lobechat/types';
import { ActionIcon } from '@lobehub/ui';
import { memo } from 'react';

import { TASK_STATUS_VISUALS } from '@/components/ExecutionStatus';
import { ICON_SIZE } from '@/const/iconSize';
import { taskListSelectors } from '@/store/task/selectors';

interface TaskStatusIconProps {
  /** Overrides the status color, e.g. to mute repeated group headers. */
  color?: string;
  size?: number;
  status: TaskStatus;
}

const TaskStatusIcon = memo<TaskStatusIconProps>(({ color, size = ICON_SIZE.md, status }) => {
  const displayStatus = taskListSelectors.getDisplayStatus(status);
  const meta = TASK_STATUS_VISUALS[status as TaskStatus] ?? TASK_STATUS_VISUALS.backlog;

  return (
    <ActionIcon
      color={color ?? meta.color}
      icon={meta.icon}
      title={displayStatus}
      size={{
        blockSize: size,
        size,
        borderRadius: '50%',
      }}
    />
  );
});

export default TaskStatusIcon;
