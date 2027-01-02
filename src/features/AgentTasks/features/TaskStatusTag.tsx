import type { TaskStatus } from '@lobechat/types';
import { type DropdownItem, DropdownMenu, Icon, type MenuInfo, Spin, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { usePermission } from '@/hooks/usePermission';

import { renderMenuExtra } from './menuExtra';
import { getTaskStatusMeta, USER_SELECTABLE_STATUSES } from './taskStatusMeta';
import { useTaskStatusChange } from './useTaskStatusChange';

export { STATUS_META, USER_SELECTABLE_STATUSES } from './taskStatusMeta';

const styles = stylex.create({
  trigger: {
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    transition: `filter ${cssVar.motionDurationMid}`,
    filter: { 'default': null, ':hover': 'brightness(0.85)' },
  },
  triggerDisabled: {
    cursor: 'not-allowed',
    display: 'inline-flex',
    opacity: 0.5,
    filter: { 'default': null, ':hover': 'none' },
  },
});

interface TaskStatusTagProps {
  children?: ReactNode;
  disableDropdown?: boolean;
  onChange?: (status: TaskStatus) => void;
  /** The task runs on a schedule or heartbeat: its `paused` status reads "Paused". */
  scheduled?: boolean;
  size?: number;
  status?: TaskStatus;
  taskIdentifier?: string;
}

const TaskStatusTag = memo<TaskStatusTagProps>(
  ({
    children,
    disableDropdown,
    onChange,
    scheduled,
    size = ICON_SIZE.md,
    status,
    taskIdentifier,
  }) => {
    const [loading, setLoading] = useState(false);
    const [open, setOpen] = useState(false);
    const { t } = useTranslation('chat');
    const { allowed: canEditTask, reason } = usePermission('create_content');
    const changeTaskStatus = useTaskStatusChange();

    const displayStatus = status ?? 'backlog';
    const meta = getTaskStatusMeta(displayStatus, scheduled);

    const handleStatusChange = useCallback(
      async (nextStatus: TaskStatus) => {
        if (!canEditTask) return;
        if (nextStatus === displayStatus) return;
        if (onChange) {
          onChange(nextStatus);
          return;
        }
        if (!taskIdentifier) return;
        setLoading(true);

        try {
          await changeTaskStatus(taskIdentifier, nextStatus);
        } finally {
          setLoading(false);
        }
      },
      [canEditTask, changeTaskStatus, displayStatus, onChange, taskIdentifier],
    );

    const handleStatusChangeRef = useRef(handleStatusChange);
    handleStatusChangeRef.current = handleStatusChange;

    useEffect(() => {
      if (!open) return;
      const onKeyDown = (event: KeyboardEvent) => {
        const num = Number.parseInt(event.key, 10);
        if (Number.isNaN(num)) return;
        const idx = num - 1;
        if (idx < 0 || idx >= USER_SELECTABLE_STATUSES.length) return;
        event.preventDefault();
        event.stopPropagation();
        void handleStatusChangeRef.current(USER_SELECTABLE_STATUSES[idx]);
        setOpen(false);
      };
      document.addEventListener('keydown', onKeyDown, true);
      return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [open]);

    const menuItems = useMemo<DropdownItem[]>(
      () =>
        USER_SELECTABLE_STATUSES.map((key, index) => {
          const statusMeta = getTaskStatusMeta(key, scheduled);
          const isCurrent = key === displayStatus;
          return {
            extra: renderMenuExtra(String(index + 1), isCurrent),
            icon: <Icon color={statusMeta.color} icon={statusMeta.icon} />,
            key,
            label: t(`taskDetail.${statusMeta.labelKey}`, { defaultValue: statusMeta.label }),
            onClick: ({ domEvent }: MenuInfo) => {
              domEvent.stopPropagation();
              void handleStatusChange(key);
            },
          };
        }),
      [displayStatus, handleStatusChange, scheduled, t],
    );

    const triggerNode =
      children ||
      (loading ? (
        <Spin size={size} style={{ color: cssVar.colorTextDescription }} />
      ) : (
        <Tooltip title={t(`taskDetail.${meta.labelKey}`, { defaultValue: meta.label })}>
          <span {...stylex.props(styles.trigger)} onClick={(e) => e.stopPropagation()}>
            <Icon color={meta.color} icon={meta.icon} size={size} />
          </span>
        </Tooltip>
      ));

    if (disableDropdown) return <>{triggerNode}</>;

    if (!canEditTask)
      return (
        <Tooltip title={reason}>
          <span {...stylex.props(styles.triggerDisabled)} onClick={(e) => e.stopPropagation()}>
            {triggerNode}
          </span>
        </Tooltip>
      );

    return (
      <DropdownMenu items={menuItems} open={open} onOpenChange={setOpen}>
        {triggerNode}
      </DropdownMenu>
    );
  },
);

export default TaskStatusTag;
