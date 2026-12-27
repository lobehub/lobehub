import { ActionIcon, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Maximize2Icon, Minimize2Icon, XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensityTokens, useHeaderActionSize } from '@/styles/density';
import { sidebarRow } from '@/styles/density.stylex';
import { electronStylish } from '@/styles/electron';
import { sx } from '@/styles/sx';

import { artboardActions } from '../store';
import { floatStyles } from '../Viewport/floatStyles';
import { type HeaderChrome, headerChrome } from './headerChrome';
import { useTitleBarInset } from './useTitleBarInset';

const BAR_PADDING = 10;

const styles = stylex.create({
  bar: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    fontSize: sidebarRow.textFontSize,
    minHeight: sidebarRow.headerHeight,
    paddingBlock: 4,
    paddingInline: BAR_PADDING,
  },
});

export const useHeaderToolSize = () => {
  const { radius } = useDensityTokens();
  return { ...useHeaderActionSize(), borderRadius: radius, strokeWidth: 1.75 };
};

/** Controls stay clickable where the header doubles as the window's title bar. */
export const headerNodrag = ({ coversWindow }: HeaderChrome) =>
  coversWindow ? electronStylish.nodrag : undefined;

interface HeaderBarProps {
  /** Shown after the window button. */
  afterExit?: ReactNode;
  /** Shown before the window button. */
  beforeExit?: ReactNode;
  /** The outline toggle and the board's name, at the start of the row. */
  children: ReactNode;
  narrow: boolean;
  /** The board is in the Works modal; the header closes it. */
  onClose?: () => void;
  /** The board covers the whole window; the header returns it to the side panel. */
  onExitFullscreen?: () => void;
  review: ReactNode;
  stage: ReactNode;
}

/** The header's layout and its window button, the same while the board loads and after. */
const HeaderBar = ({
  afterExit,
  beforeExit,
  children,
  narrow,
  onClose,
  onExitFullscreen,
  review,
  stage,
}: HeaderBarProps) => {
  const { t } = useTranslation(['project', 'common']);
  const toolSize = useHeaderToolSize();
  const chrome = headerChrome({ onClose, onExitFullscreen });
  const { coversWindow, exit } = chrome;
  const trafficLightPadding = useTitleBarInset();
  const bar = sx(
    styles.bar,
    coversWindow ? electronStylish.draggable : undefined,
    coversWindow ? { paddingInlineStart: BAR_PADDING + trafficLightPadding } : {},
  );
  const exitButton = {
    close: { icon: XIcon, onClick: onClose, title: t('close', { ns: 'common' }) },
    enterFullscreen: {
      icon: Maximize2Icon,
      onClick: () => artboardActions.setFullscreen(true),
      title: t('artboard.header.fullscreen'),
    },
    exitFullscreen: {
      icon: Minimize2Icon,
      onClick: onExitFullscreen,
      title: t('artboard.header.exitFullscreen'),
    },
  }[exit];
  const divider = <span {...stylex.props(floatStyles.divider)} />;

  const windowActions = (
    <Flexbox horizontal align={'center'} className={headerNodrag(chrome)} gap={2}>
      {beforeExit}
      <ActionIcon
        icon={exitButton.icon}
        size={toolSize}
        title={exitButton.title}
        onClick={exitButton.onClick}
      />
      {afterExit}
    </Flexbox>
  );

  if (narrow)
    return (
      <Flexbox gap={4} {...bar}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          {children}
          {windowActions}
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          {review}
          {stage}
        </Flexbox>
      </Flexbox>
    );

  return (
    <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} {...bar}>
      {children}
      <Flexbox horizontal align={'center'} gap={2}>
        {review}
        {divider}
        {stage}
        {divider}
        {windowActions}
      </Flexbox>
    </Flexbox>
  );
};

export default HeaderBar;
