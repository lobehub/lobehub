'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ToolResultRow, type ToolResultRowProps } from '@lobechat/shared-tool-ui/tool-result';
import type { TaskStatus } from '@lobechat/types';
import { ActionIcon, Flexbox, Icon, stopPropagation } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ListTodo, PanelRight, PanelRightClose } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AssigneeAvatar from '@/features/AgentTasks/features/AssigneeAvatar';
import AssigneeUserAvatar from '@/features/AgentTasks/features/AssigneeUserAvatar';
import TaskStatusTag from '@/features/AgentTasks/features/TaskStatusTag';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useUserDisplayMeta } from '@/features/AgentTasks/shared/useUserDisplayMeta';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { useTaskStore } from '@/store/task';

/** Opens and closes a task's detail in the right-side panel. */
const useTaskDetailToggle = (target?: string) => {
  const [activeTaskDetailId, showTaskDetail, openTaskDetail, closeTaskDetail] = useChatStore(
    (s) => [
      chatPortalSelectors.taskDetailId(s),
      chatPortalSelectors.showTaskDetail(s),
      s.openTaskDetail,
      s.closeTaskDetail,
    ],
  );
  const canonicalActive = useTaskStore((state) =>
    activeTaskDetailId ? (state.taskRefIndex[activeTaskDetailId] ?? activeTaskDetailId) : undefined,
  );
  const canonicalTarget = useTaskStore((state) =>
    target ? (state.taskRefIndex[target] ?? target) : undefined,
  );

  const isOpen = !!target && showTaskDetail && canonicalActive === canonicalTarget;

  return {
    isOpen,
    open: target ? () => openTaskDetail(target) : undefined,
    toggle: () => {
      if (!target) return;
      if (isOpen) closeTaskDetail();
      else openTaskDetail(target);
    },
  };
};

export interface TaskRowProps extends Pick<
  ToolResultRowProps,
  'description' | 'descriptionRows' | 'error' | 'tags'
> {
  /** The short number people use, such as `T-12`. */
  identifier?: string;
  name?: string | null;
  status?: TaskStatus;
  /** What the detail panel opens by: the task id, or its number on older messages. */
  target?: string;
}

/** A task, the same wherever it shows up: status, name, number. Opens its detail. */
export const TaskRow = memo<TaskRowProps>(({ identifier, name, status, target, ...rest }) => {
  const { t } = useTranslation('chat');
  const { isOpen, open, toggle } = useTaskDetailToggle(target);
  // Edits and runs only carry the number. The name is there once the task was read.
  const knownName = useTaskStore((s) =>
    target ? s.taskDetailMap[s.taskRefIndex[target] ?? target]?.name : undefined,
  );
  const title = name || knownName || identifier;

  return (
    <ToolResultRow
      {...rest}
      meta={title === identifier ? undefined : identifier}
      title={title}
      actions={
        open && (
          <ActionIcon
            active={isOpen}
            icon={isOpen ? PanelRightClose : PanelRight}
            size={'small'}
            title={t(isOpen ? 'taskDetail.closeDetail' : 'taskDetail.openDetail')}
            onClick={(event) => {
              stopPropagation(event);
              toggle();
            }}
          />
        )
      }
      icon={
        status ? (
          <TaskStatusTag disableDropdown size={ICON_SIZE.xs} status={status} />
        ) : (
          <Icon color={cssVar.colorTextTertiary} icon={ListTodo} size={ICON_SIZE.xs} />
        )
      }
      onClick={open}
    />
  );
});

TaskRow.displayName = 'TaskRow';

/** An agent's avatar and name. */
export const AssigneeInline = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('plugin');
  const agentMeta = useAgentDisplayMeta(agentId, { fallbackToDefault: false });

  return (
    <Flexbox horizontal align={'center'} gap={6}>
      <AssigneeAvatar agentId={agentId} fallbackToDefault={false} size={18} />
      <span>{agentMeta?.title || t('toolResult.agent.untitled')}</span>
    </Flexbox>
  );
});

AssigneeInline.displayName = 'AssigneeInline';

/** A workspace member's avatar and name, the human twin of `AssigneeInline`. */
export const MemberAssigneeInline = memo<{ userId: string }>(({ userId }) => {
  const meta = useUserDisplayMeta(userId);

  return (
    <Flexbox horizontal align={'center'} gap={6}>
      <AssigneeUserAvatar size={18} userId={userId} />
      <span>{meta?.title || userId}</span>
    </Flexbox>
  );
});

MemberAssigneeInline.displayName = 'MemberAssigneeInline';
