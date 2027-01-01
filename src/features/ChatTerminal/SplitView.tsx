'use client';

import { ActionIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import { Fragment, type PointerEvent as ReactPointerEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import { paneMarker } from './markers.stylex';
import { DIVIDER_WIDTH, paneTrackWidth, resizePanes } from './paneLayout';
import type { TerminalPane } from './store';
import TerminalView from './TerminalView';

/** Centers the 1px line in the divider's hit area. */
const DIVIDER_LINE_OFFSET = (DIVIDER_WIDTH - 1) / 2;

const styles = stylex.create({
  close: {
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: '2px',
    insetInlineEnd: '2px',
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', paneMarker)]: 1,
      [stylex.when.ancestor(':focus-within', paneMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
  divider: {
    'cursor': 'col-resize',
    'position': 'relative',
    'flex': 'none',
    '::after': {
      content: "''",
      position: 'absolute',
      insetBlock: 0,
      inlineSize: '1px',
      backgroundColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorPrimary },
      backgroundImage: 'none',
      transition: 'background 0.15s',
    },
  },
  // DIVIDER_WIDTH lives with the resize math, outside what StyleX can read.
  dividerSize: (width: number, lineOffset: number) => ({
    'inlineSize': width,
    '::after': { insetInlineStart: lineOffset },
  }),
  pane: {
    position: 'relative',
    overflow: 'hidden',
    minInlineSize: 0,
    transition: 'opacity 0.15s',
    // Set only while split, so a lone pane is never dimmed.
    opacity: { 'default': null, ':is([data-inactive-pane])': 0.7 },
  },
  root: {
    display: 'flex',
    blockSize: '100%',
  },
});

interface SplitViewProps {
  activePaneId: string;
  onActivatePane: (paneId: string) => void;
  onClosePane: (paneId: string) => void;
  onResize: (flex: number[]) => void;
  panes: TerminalPane[];
}

const SplitView = ({
  activePaneId,
  onActivatePane,
  onClosePane,
  onResize,
  panes,
}: SplitViewProps) => {
  const { t } = useTranslation('chat');
  const rootRef = useRef<HTMLDivElement>(null);
  const [dragFlex, setDragFlex] = useState<number[]>();

  const flex = dragFlex?.length === panes.length ? dragFlex : panes.map((pane) => pane.flex);
  const split = panes.length > 1;

  const handleDividerDown =
    (dividerIndex: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root) return;
      event.preventDefault();

      const startX = event.clientX;
      const start = [...flex];
      const trackWidth = paneTrackWidth(root.getBoundingClientRect().width, panes.length);
      let latest = start;

      const handleMove = (moveEvent: PointerEvent) => {
        const next = resizePanes(start, dividerIndex, moveEvent.clientX - startX, trackWidth);
        if (!next) return;
        latest = next;
        setDragFlex(next);
      };

      const handleUp = () => {
        globalThis.removeEventListener('pointermove', handleMove);
        globalThis.removeEventListener('pointerup', handleUp);
        setDragFlex(undefined);
        onResize(latest);
      };

      globalThis.addEventListener('pointermove', handleMove);
      globalThis.addEventListener('pointerup', handleUp);
    };

  return (
    <div {...stylex.props(styles.root)} ref={rootRef}>
      {panes.map((pane, index) => (
        <Fragment key={pane.id}>
          {index > 0 && (
            <div
              {...stylex.props(
                styles.divider,
                styles.dividerSize(DIVIDER_WIDTH, DIVIDER_LINE_OFFSET),
              )}
              onPointerDown={handleDividerDown(index - 1)}
            />
          )}
          <div
            {...sx(styles.pane, paneMarker, { flex: `${flex[index]} 1 0` })}
            data-inactive-pane={split && pane.id !== activePaneId ? '' : undefined}
            onPointerDownCapture={() => onActivatePane(pane.id)}
          >
            {split && (
              <div data-pane-close {...stylex.props(styles.close)}>
                <ActionIcon
                  icon={XIcon}
                  size={{ blockSize: 20, size: 12 }}
                  title={t('terminalPanel.closePane')}
                  onClick={() => onClosePane(pane.id)}
                />
              </div>
            )}
            <TerminalView sessionId={pane.id} />
          </div>
        </Fragment>
      ))}
    </div>
  );
};

export default SplitView;
