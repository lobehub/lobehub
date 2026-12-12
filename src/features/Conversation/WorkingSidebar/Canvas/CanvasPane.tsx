import { Center, Empty, Flexbox, Skeleton, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Loader2Icon, PanelsTopLeftIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import PortalMoreMenu from '@/features/Portal/components/PortalMoreMenu';
import { densityTokens, sidebarRow } from '@/styles/density.stylex';

import CanvasFrame from './CanvasFrame';
import CanvasShareButton from './CanvasShareButton';
import { useCanvasMoreMenu } from './useCanvasMoreMenu';
import { useAwaitingCanvasSave, useCanvasTabView, useCanvasVersion } from './useCanvasVersion';
import { usePendingCanvasUpdate } from './usePendingCanvasUpdate';

const spin = stylex.keyframes({
  to: { transform: 'rotate(360deg)' },
});

const styles = stylex.create({
  body: {
    minHeight: 0,
    position: 'relative',
  },
  content: {
    minHeight: 0,
  },
  dimmed: {
    filter: 'grayscale(1)',
    opacity: 0.45,
    pointerEvents: 'none',
    transition: 'opacity 0.2s ease',
  },
  pill: {
    fontSize: '12px',
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorder,
    borderRadius: 999,
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: cssVar.boxShadowSecondary,
    insetBlockStart: 52,
    insetInlineStart: '50%',
    paddingBlock: 6,
    paddingInline: densityTokens['--lobe-density-content-gap'],
    position: 'absolute',
    transform: 'translateX(-50%)',
    zIndex: 1,
  },
  spin: {
    animationDuration: '1s',
    animationIterationCount: 'infinite',
    animationName: spin,
    animationTimingFunction: 'linear',
  },
  title: {
    color: cssVar.colorTextTertiary,
    flex: '1',
    fontSize: sidebarRow.labelFontSize,
    fontWeight: sidebarRow.labelFontWeight,
    minWidth: 0,
  },
  toolbar: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    height: sidebarRow.toolbarHeight,
    minWidth: 0,
    paddingInlineEnd: sidebarRow.toolbarPaddingInlineEnd,
    paddingInlineStart: sidebarRow.toolbarPaddingInlineStart,
  },
});

interface CanvasPaneProps {
  canvasId: string;
}

const CanvasPane = memo<CanvasPaneProps>(({ canvasId }) => {
  const { t } = useTranslation('portal');
  const view = useCanvasTabView(canvasId);
  const { data, isLoading, mutate } = useCanvasVersion(view);
  const moreMenu = useCanvasMoreMenu(view, data, () => mutate());
  const pending = usePendingCanvasUpdate(canvasId);
  const awaitingSave = useAwaitingCanvasSave(view, data?.metadata.manifestKey);
  const showPending =
    (pending || awaitingSave) && (!view.version || view.version === data?.latestVersion);

  if (isLoading && !data) {
    return (
      <Flexbox gap={16} padding={24}>
        <Skeleton height={24} width={'40%'} />
        <Skeleton height={120} width={'100%'} />
        <Skeleton height={16} width={'80%'} />
        <Skeleton height={16} width={'60%'} />
      </Flexbox>
    );
  }

  if (!data) {
    return (
      <Center paddingBlock={24}>
        <Empty description={t('canvas.notFound')} icon={PanelsTopLeftIcon} />
      </Center>
    );
  }

  return (
    <Flexbox flex={1} {...stylex.props(styles.body)}>
      <Flexbox horizontal align={'center'} flex={'none'} gap={4} {...stylex.props(styles.toolbar)}>
        <Tag size={'small'}>{`v${data.version}`}</Tag>
        <Text ellipsis {...stylex.props(styles.title)}>
          {data.title}
        </Text>
        {/* Two ghost icon buttons: their own padding is the separation, so the
            flex gap only needs to keep the hover washes from touching. */}
        <Flexbox horizontal align={'center'} flex={'none'} gap={2}>
          <CanvasShareButton data={data} onShared={() => mutate()} />
          <PortalMoreMenu config={moreMenu} outdent={'end'} />
        </Flexbox>
      </Flexbox>
      {showPending && (
        <Flexbox horizontal align={'center'} gap={8} {...stylex.props(styles.pill)}>
          <Loader2Icon size="1em" {...stylex.props(styles.spin)} />
          <Text fontSize={12}>{t('canvas.generating', { version: data.latestVersion + 1 })}</Text>
        </Flexbox>
      )}
      <Flexbox flex={1} {...stylex.props(styles.content, showPending && styles.dimmed)}>
        <CanvasFrame
          canvasId={data.canvasId}
          key={data.metadata.manifestKey}
          version={data.version}
        />
      </Flexbox>
    </Flexbox>
  );
});

CanvasPane.displayName = 'WorkingSidebarCanvasPane';

export default CanvasPane;
