'use client';

import { createStaticStyles, cssVar, Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import SkeletonBar from '@/components/Skeleton/Bar';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { densityVars } from '@/styles/densityVars';

import { TASK_DETAIL_PAGE_WIDTH, taskDetailLayoutStyles as layout } from './taskDetailLayoutStyles';

const styles = createStaticStyles(({ css }) => ({
  acceptance: css`
    overflow: hidden;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};
  `,
  divider: css`
    width: 100%;
    height: 1px;
    background: ${cssVar.colorBorderSecondary};
  `,
}));

const TaskDetailBodySkeleton = () => (
  <Flexbox aria-busy className={layout.root} flex={1}>
    <div className={layout.grid}>
      <Flexbox className={layout.main} gap={12}>
        <Flexbox style={{ paddingBlock: 4 }}>
          <SkeletonBar height={24} width={'min(520px, 56%)'} />
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={10}>
          <SkeletonBar height={32} radius={6} width={88} />
          <SkeletonBar height={14} width={64} />
        </Flexbox>
      </Flexbox>
      <div className={layout.side}>
        <div className={layout.properties}>
          {Array.from({ length: 4 }).map((_, index) => (
            <Flexbox
              horizontal
              align={'center'}
              className={layout.propertyItem}
              gap={8}
              key={index}
            >
              <SkeletonBar height={16} radius={4} width={16} />
              <SkeletonBar height={14} width={index % 2 === 1 ? 84 : 68} />
            </Flexbox>
          ))}
        </div>
      </div>
      <Flexbox className={layout.body} gap={densityVars.space4xl}>
        <Flexbox gap={12}>
          <SkeletonBar height={14} width={'94%'} />
          <SkeletonBar height={14} width={'88%'} />
          <SkeletonBar height={14} width={'72%'} />
        </Flexbox>

        <Flexbox gap={12}>
          <Flexbox horizontal align={'center'} gap={8}>
            <SkeletonBar height={16} radius={'50%'} width={16} />
            <SkeletonBar height={18} width={112} />
          </Flexbox>
          <Flexbox className={styles.acceptance}>
            {Array.from({ length: 3 }).map((_, index) => (
              <Flexbox key={index}>
                {index > 0 && <div className={styles.divider} />}
                <Flexbox horizontal align={'center'} gap={10} padding={'12px'}>
                  <SkeletonBar height={16} radius={'50%'} width={16} />
                  <SkeletonBar height={12} width={24} />
                  <SkeletonBar height={14} width={`${58 + index * 9}%`} />
                </Flexbox>
              </Flexbox>
            ))}
          </Flexbox>
        </Flexbox>
      </Flexbox>
    </div>
  </Flexbox>
);

const TaskDetailSkeleton = memo<RouteSkeletonProps>(({ chrome = 'page' }) =>
  chrome === 'body' ? (
    <TaskDetailBodySkeleton />
  ) : (
    <Flexbox flex={1} height={'100%'}>
      <NavHeader />
      <Flexbox flex={1} style={{ minHeight: 0, overflowY: 'auto' }}>
        <WideScreenContainer minWidth={TASK_DETAIL_PAGE_WIDTH}>
          <TaskDetailBodySkeleton />
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  ),
);

TaskDetailSkeleton.displayName = 'TaskDetailSkeleton';

export default TaskDetailSkeleton;
