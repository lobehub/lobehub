'use client';

import { Block, ContextMenuTrigger, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { KeyboardEvent } from 'react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { DENSITY_TOKENS, useInterfaceDensity } from '@/styles/density';

import GoalAgentLabel from './GoalAgentLabel';
import GoalArchivedMark from './GoalArchivedMark';
import GoalItemMoreButton from './GoalItemMoreButton';
import { goalItemPath } from './goalItemPath';
import GoalPrivateMark from './GoalPrivateMark';
import { GoalProgress } from './GoalProgress';
import GoalStatusGlyph from './GoalStatusGlyph';
import { goalListRowMarker } from './markers.stylex';
import type { GoalItemProps } from './types';
import { useGoalItemMenu } from './useGoalMenuItems';

/* A phone row wraps: the title takes the first line, agent / progress / menu
   the second. Same breakpoint as GoalProgress. */
const PHONE = '@media (width <= 767px)';
const HOVERED = ':is(:hover, [data-popup-open])';

const styles = stylex.create({
  row: {
    minWidth: 0,
    borderRadius: 0,
    // A row after another one draws the divider above itself (`& + &`); rows
    // are the only, contiguous children of the list.
    borderBlockStartWidth: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', goalListRowMarker)]: '1px',
    },
    borderBlockStartStyle: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', goalListRowMarker)]: 'solid',
    },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', goalListRowMarker)]: cssVar.colorBorderSecondary,
    },
    backgroundColor: { default: null, [HOVERED]: cssVar.colorFillQuaternary },
    backgroundImage: { default: null, [HOVERED]: 'none' },
    flexWrap: { default: null, [PHONE]: 'wrap' },
    rowGap: { default: null, [PHONE]: '6px' },
  },
  title: {
    flex: '1',
    minWidth: 0,
    flexBasis: { default: null, [PHONE]: '100%' },
  },
});

export const GoalListItem = memo<GoalItemProps>(({ globalScopeId, goal: item, projectId }) => {
  const density = useInterfaceDensity();
  const { listRowHeight } = DENSITY_TOKENS[density];
  const navigate = useWorkspaceAwareNavigate();
  const { aid } = useActiveRouteParams<{ aid?: string }>();
  const { goal } = item;
  // On the project Goals page there is no `aid` in the route, and a goal created
  // there has no responsible agent either — so fall back the same way tasks do,
  // to the bare detail route. Without this every card there is a dead link.
  const agentId = aid ?? goal.agentId;
  const handleClick = () => {
    navigate(goalItemPath({ agentId, crossAgent: !!globalScopeId, goalId: goal.id }));
  };
  const menuItems = useGoalItemMenu({
    agentId,
    globalScopeId,
    goal,
    projectId,
    routeAgentId: aid,
  });
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    handleClick();
  };

  return (
    <ContextMenuTrigger items={menuItems}>
      <Block
        clickable
        horizontal
        align={'center'}
        className={stylex.props(styles.row, goalListRowMarker).className}
        gap={12}
        justify={'space-between'}
        paddingBlock={(listRowHeight - 28) / 2}
        paddingInline={12}
        role={'link'}
        tabIndex={0}
        variant={'borderless'}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      >
        <Flexbox className={stylex.props(styles.title).className} gap={4}>
          <Flexbox horizontal align={'center'} gap={7}>
            <GoalStatusGlyph size={ICON_SIZE.sm} status={goal.status} />
            <Text ellipsis fontSize={density === 'compact' ? 14 : 15} weight={600}>
              {goal.title}
            </Text>
            <GoalPrivateMark goal={goal} />
            <GoalArchivedMark goal={goal} />
          </Flexbox>
          {goal.requirement && goal.requirement !== goal.title && (
            <Text ellipsis fontSize={12} type={'secondary'}>
              {goal.requirement}
            </Text>
          )}
        </Flexbox>
        {globalScopeId && <GoalAgentLabel agentId={goal.agentId} />}
        <GoalProgress
          pendingDecisions={item.pendingDecisions}
          taskDone={item.taskDone}
          taskTotal={item.taskTotal}
          totalRunCost={item.totalRunCost}
          totalRunDuration={item.totalRunDuration}
        />
        <GoalItemMoreButton items={menuItems} />
      </Block>
    </ContextMenuTrigger>
  );
});

GoalListItem.displayName = 'GoalListItem';
