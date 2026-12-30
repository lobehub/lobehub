import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LayersIcon, ListTreeIcon, MessageCirclePlusIcon, MousePointer2Icon } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { sidebarRow } from '@/styles/density.stylex';

import { floatStyles } from '../Viewport/floatStyles';
import { toolbarStyles } from '../Viewport/toolbarStyles';
import FlowArt from './FlowArt';
import HeaderBar, { useHeaderToolSize } from './HeaderBar';
import { useNarrow } from './useNarrow';

const STAGE_SWITCH = { height: 28, width: 100 };

const styles = stylex.create({
  root: {
    minHeight: 0,
    minWidth: 0,
  },
  stage: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgLayout,
    boxSizing: 'border-box',
    display: 'flex',
    flex: '1',
    justifyContent: 'center',
    minHeight: 0,
    overflow: 'hidden',
    // The bottom clears the toolbar, as fitting the real boards does.
    paddingBlockEnd: 72,
    paddingBlockStart: 32,
    paddingInline: '12%',
    position: 'relative',
  },
  toolbar: {
    color: cssVar.colorTextQuaternary,
    pointerEvents: 'none',
  },
  toolIcon: {
    alignItems: 'center',
    display: 'flex',
    height: 30,
    justifyContent: 'center',
    width: 30,
  },
});

interface BoardSkeletonProps {
  onClose?: () => void;
  onExitFullscreen?: () => void;
}

/**
 * The board before its data is in: the same header and toolbar places, and a sketch of a flow
 * where the boards will land. The window button already works, so a slow board can be left.
 */
const BoardSkeleton = ({ onClose, onExitFullscreen }: BoardSkeletonProps) => {
  const { t } = useTranslation('project');
  const toolSize = useHeaderToolSize();
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = !!useNarrow(rootRef);

  return (
    <Flexbox
      aria-busy
      aria-label={t('artboard.loading')}
      flex={1}
      height={'100%'}
      ref={rootRef}
      role={'status'}
      {...stylex.props(styles.root)}
    >
      <HeaderBar
        narrow={narrow}
        review={<span />}
        stage={
          <Flexbox horizontal align={'center'} gap={8}>
            <SkeletonBar height={STAGE_SWITCH.height} width={STAGE_SWITCH.width} />
            <SkeletonBar height={sidebarRow.controlHeight} width={72} />
          </Flexbox>
        }
        onClose={onClose}
        onExitFullscreen={onExitFullscreen}
      >
        <Flexbox horizontal align={'center'} gap={2}>
          <ActionIcon
            disabled
            aria-label={t('artboard.header.outline')}
            icon={ListTreeIcon}
            size={toolSize}
          />
          {!narrow && <span {...stylex.props(floatStyles.divider)} />}
          <Flexbox horizontal align={'center'} gap={8} paddingInline={'10px 8px'}>
            <Icon color={cssVar.colorTextQuaternary} icon={LayersIcon} />
            <SkeletonBar height={14} width={120} />
          </Flexbox>
        </Flexbox>
      </HeaderBar>
      <div {...stylex.props(styles.stage)}>
        <FlowArt />
        <div
          aria-hidden
          {...stylex.props(floatStyles.float, floatStyles.bar, toolbarStyles.bar, styles.toolbar)}
        >
          <span {...stylex.props(styles.toolIcon)}>
            <Icon icon={MousePointer2Icon} size={ICON_SIZE.lg} />
          </span>
          <span {...stylex.props(styles.toolIcon)}>
            <Icon icon={MessageCirclePlusIcon} size={ICON_SIZE.lg} />
          </span>
          <span {...stylex.props(floatStyles.divider, toolbarStyles.divider)} />
          <Flexbox align={'center'} height={30} justify={'center'} width={61}>
            <SkeletonBar height={12} width={40} />
          </Flexbox>
        </div>
      </div>
    </Flexbox>
  );
};

export default BoardSkeleton;
