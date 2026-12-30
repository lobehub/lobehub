import { Skeleton } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

import TaskItemSkeleton from './TaskItemSkeleton';

/**
 * Mirrors the geometry of `KanbanBoard`'s board and `KanbanColumn`'s column,
 * header, body and card. Kept apart from them because the route skeleton sits in
 * the entry chunk, which must not pull in dnd-kit or the task stores.
 */
const styles = stylex.create({
  board: {
    display: 'flex',
    flex: '1',
    gap: densityTokens['--lobe-density-section-gap'],
    overflow: 'hidden',
    paddingBlock: `0 ${densityTokens['--lobe-density-page-padding-block-end']}`,
    paddingInline: densityTokens['--lobe-density-page-padding-inline'],
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-gap'],
    paddingBlockStart: '0',
    paddingBlockEnd: '12px',
    paddingInline: '8px',
  },
  card: {
    background: cssVar.colorBgElevated,
    borderRadius: cssVar.borderRadiusLG,
    boxShadow: cssVar.boxShadowTertiary,
  },
  column: {
    background: cssVar.colorFillQuaternary,
    borderRadius: cssVar.borderRadiusLG,
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    maxHeight: '100%',
    width: '300px',
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: '6px',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInlineStart: '12px',
    paddingInlineEnd: '8px',
  },
});

/** A column header whose group is not known yet: icon, label and count. */
export const KanbanColumnHeaderSkeleton = () => (
  <>
    <Skeleton.Avatar shape={'square'} size={16} style={{ borderRadius: 4, flex: 'none' }} />
    <Skeleton height={14} style={{ minWidth: 64 }} width={64} />
    <Skeleton height={12} style={{ minWidth: 20 }} width={20} />
  </>
);

/** The cards a loading column shows. */
export const KanbanCardsSkeleton = () =>
  Array.from({ length: 3 }).map((_, index) => (
    <div key={index} {...stylex.props(styles.card)}>
      <TaskItemSkeleton variant={'compact'} />
    </div>
  ));

/**
 * The board before its columns are known. The tasks route skeleton renders it
 * for a user whose task list is in board mode, so a reload does not show a list
 * first.
 */
const KanbanBoardSkeleton = ({ columns = 3 }: { columns?: number }) => (
  <div {...stylex.props(styles.board)}>
    {Array.from({ length: columns }).map((_, index) => (
      <div key={index} {...stylex.props(styles.column)}>
        <div {...stylex.props(styles.header)}>
          <KanbanColumnHeaderSkeleton />
        </div>
        <div {...stylex.props(styles.body)}>
          <KanbanCardsSkeleton />
        </div>
      </div>
    ))}
  </div>
);

export default KanbanBoardSkeleton;
