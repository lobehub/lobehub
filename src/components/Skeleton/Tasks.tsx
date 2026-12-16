'use client';

import { Block, Divider, Flexbox } from '@lobehub/ui';
import { Fragment } from 'react';
import { useSearchParams } from 'react-router';

import KanbanBoardSkeleton from '@/features/AgentTasks/AgentTaskList/KanbanSkeleton';
import TaskItemSkeleton from '@/features/AgentTasks/AgentTaskList/TaskItemSkeleton';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

/**
 * The task list in the view it reopens in: the persisted list / board mode,
 * except the scheduled tab, which has no board (`resolveTaskCollectionView`) and
 * keeps the list skeleton even where it opens as a calendar.
 */
const TasksSkeleton = ({ chrome = 'page' }: RouteSkeletonProps) => {
  const viewMode = useGlobalStore(systemStatusSelectors.taskListViewMode);
  const [searchParams] = useSearchParams();
  const isBoard = viewMode === 'kanban' && searchParams.get('collection') !== 'scheduled';

  return (
    <Flexbox aria-busy flex={1} height={'100%'}>
      {chrome !== 'body' && <NavHeader />}
      {isBoard ? (
        <Flexbox flex={1} style={{ overflow: 'hidden' }}>
          <KanbanBoardSkeleton />
        </Flexbox>
      ) : (
        <WideScreenContainer
          fullWidth
          gap={16}
          paddingBlock={16}
          paddingInline={16}
          wrapperStyle={{ flex: 1, overflowY: 'auto' }}
        >
          <Block gap={2} padding={2} variant={'borderless'}>
            {Array.from({ length: 5 }).map((_, index) => (
              <Fragment key={index}>
                <TaskItemSkeleton />
                {index !== 4 && <Divider dashed />}
              </Fragment>
            ))}
          </Block>
        </WideScreenContainer>
      )}
    </Flexbox>
  );
};

export default TasksSkeleton;
