'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import SkeletonBar from '@/components/Skeleton/Bar';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { densityVars } from '@/styles/densityVars';

import { TASK_DETAIL_PAGE_WIDTH, taskDetailLayoutStyles as layout } from './taskDetailLayoutStyles';

const styles = stylex.create({
  acceptance: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
  divider: {
    width: '100%',
    height: '1px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
});

const TaskDetailBodySkeleton = () => (
  <Flexbox aria-busy className={stylex.props(layout.root).className} flex={1}>
    <div {...stylex.props(layout.grid)}>
      <Flexbox className={stylex.props(layout.main).className} gap={12}>
        <Flexbox style={{ paddingBlock: 4 }}>
          <SkeletonBar height={24} width={'min(520px, 56%)'} />
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={10}>
          <SkeletonBar height={32} radius={6} width={88} />
          <SkeletonBar height={14} width={64} />
        </Flexbox>
      </Flexbox>
      <div {...stylex.props(layout.side)}>
        <div {...stylex.props(layout.properties)}>
          {Array.from({ length: 4 }).map((_, index) => (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(layout.propertyItem).className}
              gap={8}
              key={index}
            >
              <SkeletonBar height={16} radius={4} width={16} />
              <SkeletonBar height={14} width={index % 2 === 1 ? 84 : 68} />
            </Flexbox>
          ))}
        </div>
      </div>
      <Flexbox className={stylex.props(layout.body).className} gap={densityVars.space4xl}>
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
          <Flexbox className={stylex.props(styles.acceptance).className}>
            {Array.from({ length: 3 }).map((_, index) => (
              <Flexbox key={index}>
                {index > 0 && <div {...stylex.props(styles.divider)} />}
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
