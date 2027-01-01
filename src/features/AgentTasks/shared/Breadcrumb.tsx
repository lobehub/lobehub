import { agentDisplayName } from '@lobechat/types';
import { Breadcrumb as BaseBreadcrumb, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useShallow } from 'zustand/react/shallow';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useTaskStore } from '@/store/task';
import { sx } from '@/styles/sx';
import { isMobileSurface } from '@/utils/mobileSurface';

import { breadcrumbFallback, styles } from './style';
import type { TaskCollection } from './taskCollection';
import { taskDetailPath } from './taskDetailPath';
import {
  useTaskListCrumbTarget,
  useTaskListOriginState,
  useTaskListRootCrumb,
} from './taskListOrigin';
import { useAgentDisplayMeta } from './useAgentDisplayMeta';

/** The root crumb is named after the list tab it leads back to, as the tab strip names it. */
const ROOT_CRUMB_LABEL_KEYS = {
  mine: 'taskList.mine.title',
  scheduled: 'tab.scheduled',
  tasks: 'taskList.all',
} as const satisfies Record<TaskCollection, string>;

interface BreadcrumbProps {
  taskId?: string;
}

const Breadcrumb = memo<BreadcrumbProps>(({ taskId }) => {
  const { t } = useTranslation('chat');
  const { aid } = useParams<{ aid?: string }>();
  const agentMeta = useAgentDisplayMeta(aid);
  // Crumbs lead back to the list the detail was opened from, filters included,
  // when that list is the crumb's own list; otherwise to the bare list.
  const rootCrumb = useTaskListRootCrumb();
  const agentTasksTarget = useTaskListCrumbTarget(aid ? `/agent/${aid}/tasks` : '/tasks');
  const taskListOriginState = useTaskListOriginState();
  const taskTitle = useTaskStore((s) =>
    taskId ? s.taskDetailMap[s.taskRefIndex?.[taskId] ?? taskId]?.name : undefined,
  );
  const taskIdentifier = useTaskStore((s) =>
    taskId ? s.taskDetailMap[s.taskRefIndex?.[taskId] ?? taskId]?.identifier : undefined,
  );
  const ancestors = useTaskStore(
    useShallow((s) => {
      if (!taskId) return [];
      const chain: Array<{
        id: string;
        agentId?: string | null;
        identifier: string;
        name?: string | null;
      }> = [];
      const visited = new Set<string>([taskId]);
      let cursor = s.taskDetailMap[s.taskRefIndex?.[taskId] ?? taskId]?.parent;
      while (cursor?.id && !visited.has(cursor.id)) {
        const detail = s.taskDetailMap[cursor.id];
        visited.add(cursor.id);
        chain.push({
          id: cursor.id,
          agentId: cursor.agentId === undefined ? detail?.agentId : cursor.agentId,
          identifier: cursor.identifier,
          name: cursor.name ?? detail?.name,
        });
        cursor = detail?.parent;
      }
      return chain.reverse();
    }),
  );

  const rootLabel = (
    <Text color={'inherit'} style={{ whiteSpace: 'nowrap' }} weight={500}>
      {t(ROOT_CRUMB_LABEL_KEYS[rootCrumb.collection])}
    </Text>
  );

  const agentCrumb =
    aid && agentMeta
      ? {
          key: `agent-${aid}`,
          title: (
            <Text
              ellipsis
              color={'inherit'}
              style={{ maxWidth: 160 }}
              type={taskId ? undefined : 'secondary'}
              weight={500}
            >
              {agentDisplayName(agentMeta)}
            </Text>
          ),
        }
      : undefined;

  // The agent crumb links to its task list only when it is not the current page
  // (i.e. when a deeper task crumb follows it).
  const agentCrumbNode =
    agentCrumb && taskId
      ? {
          ...agentCrumb,
          title: (
            <WorkspaceLink escape={agentTasksTarget.escape} to={agentTasksTarget.to}>
              {agentCrumb.title}
            </WorkspaceLink>
          ),
        }
      : agentCrumb;

  const ancestorCrumbs = ancestors.map(({ id, identifier, agentId, name }) => ({
    key: id,
    title: (
      <WorkspaceLink
        state={taskListOriginState}
        to={taskDetailPath(identifier, agentId ?? undefined, name)}
      >
        <Text color={'inherit'} weight={500}>
          {identifier}
        </Text>
      </WorkspaceLink>
    ),
  }));

  const currentTaskCrumb = taskId
    ? {
        title: (
          <span
            style={{
              alignItems: 'center',
              display: 'inline-flex',
              gap: 6,
              maxWidth: '100%',
              minWidth: 0,
            }}
          >
            {taskIdentifier && (
              <Text
                as={'span'}
                color={'inherit'}
                style={{ flexShrink: 0 }}
                type={'secondary'}
                weight={500}
              >
                {taskIdentifier}
              </Text>
            )}
            <Text
              ellipsis
              as={'span'}
              color={'inherit'}
              style={{ flex: '1 1 auto', maxWidth: 240, minWidth: 0 }}
              weight={500}
            >
              {taskTitle || taskId}
            </Text>
          </span>
        ),
      }
    : undefined;

  return (
    <BaseBreadcrumb
      {...sx(styles.breadcrumb, breadcrumbFallback.breadcrumb)}
      separator={<Icon icon={ChevronRight} />}
      classNames={{
        item: stylex.props(styles.breadcrumbItem).className,
        separator: stylex.props(styles.breadcrumbSeparator).className,
      }}
      items={[
        // On a phone the header's back button already leads up, and there is
        // no room for the root crumb beside the task title.
        ...(isMobileSurface() && (taskId || agentCrumbNode)
          ? []
          : [
              {
                title:
                  taskId || agentCrumbNode ? (
                    <WorkspaceLink escape={rootCrumb.escape} to={rootCrumb.to}>
                      {rootLabel}
                    </WorkspaceLink>
                  ) : (
                    rootLabel
                  ),
              },
            ]),
        ...(agentCrumbNode ? [agentCrumbNode] : []),
        ...ancestorCrumbs,
        ...(currentTaskCrumb ? [currentTaskCrumb] : []),
      ]}
    />
  );
});

export default Breadcrumb;
