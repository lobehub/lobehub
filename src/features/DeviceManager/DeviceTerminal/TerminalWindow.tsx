'use client';

import { ActionIcon, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  EraserIcon,
  Maximize2Icon,
  Minimize2Icon,
  RotateCwIcon,
  SquareTerminalIcon,
} from 'lucide-react';
import { memo, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { xtermManager } from '@/features/ChatTerminal/xtermManager';

import type { TerminalConnection } from './availability';
import { useTerminalSize } from './useTerminalSize';

const styles = stylex.create({
  frame: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',

    height: 'calc(100vh - 300px)',
    minHeight: 420,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,

    backgroundColor: cssVar.colorBgContainer,
  },
  fullscreen: {
    height: '100vh',
    minHeight: 0,
    borderWidth: 0,
    borderRadius: 0,
  },
  titleBar: {
    flexShrink: 0,
    gap: 8,
    alignItems: 'center',

    height: 36,
    paddingInlineStart: 12,
    paddingInlineEnd: 6,
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,

    fontSize: 12,

    backgroundColor: cssVar.colorFillQuaternary,
  },
  title: {
    overflow: 'hidden',
    flex: '1',

    minWidth: 0,

    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  body: {
    overflow: 'hidden',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    minHeight: 0,
  },
  statusBar: {
    flexShrink: 0,
    gap: 12,
    alignItems: 'center',
    justifyContent: 'space-between',

    height: 26,
    paddingInline: 12,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,

    fontSize: 11,
    color: cssVar.colorTextTertiary,

    backgroundColor: cssVar.colorFillQuaternary,
  },
  size: {
    fontFamily: cssVar.fontFamilyCode,
    fontVariantNumeric: 'tabular-nums',
  },
  dot: {
    flexShrink: 0,
    width: 6,
    height: 6,
    borderRadius: '50%',
  },
  connected: { backgroundColor: cssVar.colorSuccess },
  connecting: { backgroundColor: cssVar.colorTextQuaternary },
  ended: { backgroundColor: cssVar.colorTextQuaternary },
  reconnecting: { backgroundColor: cssVar.colorWarning },
  unavailable: { backgroundColor: cssVar.colorError },
});

const STATUS_KEY = {
  connected: 'devices.terminal.status.connected',
  connecting: 'devices.terminal.status.connecting',
  ended: 'devices.terminal.status.ended',
  reconnecting: 'devices.terminal.status.reconnecting',
  unavailable: 'devices.terminal.status.unavailable',
} as const;

interface TerminalWindowProps {
  children: ReactNode;
  connection: TerminalConnection;
  onRestart: () => void;
  restartDisabled?: boolean;
  /** The live shell, when there is one: enables clear and the size readout. */
  sessionId?: string;
  /** Title bar text, e.g. `zsh — /home/dev`. */
  title: string;
}

/**
 * A terminal shown as a window: a title bar naming the shell and where it runs,
 * with clear / full screen / restart, the terminal itself, and a status bar
 * with the connection state and the grid size.
 */
const TerminalWindow = memo<TerminalWindowProps>(
  ({ children, connection, onRestart, restartDisabled, sessionId, title }) => {
    const { t } = useTranslation('setting');
    const frameRef = useRef<HTMLDivElement>(null);
    const [fullscreen, setFullscreen] = useState(false);
    const size = useTerminalSize(sessionId);

    useEffect(() => {
      const onChange = () => {
        setFullscreen(!!frameRef.current && document.fullscreenElement === frameRef.current);
        if (sessionId) xtermManager.focus(sessionId);
      };
      document.addEventListener('fullscreenchange', onChange);
      return () => document.removeEventListener('fullscreenchange', onChange);
    }, [sessionId]);

    const toggleFullscreen = () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void frameRef.current?.requestFullscreen();
    };

    const clear = () => {
      if (!sessionId) return;
      xtermManager.clear(sessionId);
      xtermManager.focus(sessionId);
    };

    return (
      <div ref={frameRef} {...stylex.props(styles.frame, fullscreen && styles.fullscreen)}>
        <Flexbox horizontal {...stylex.props(styles.titleBar)}>
          <Icon icon={SquareTerminalIcon} style={{ color: cssVar.colorTextTertiary }} />
          <span title={title} {...stylex.props(styles.title)}>
            {title}
          </span>
          <ActionIcon
            disabled={!sessionId}
            icon={EraserIcon}
            size={'small'}
            title={t('devices.terminal.clear')}
            onClick={clear}
          />
          <ActionIcon
            icon={fullscreen ? Minimize2Icon : Maximize2Icon}
            size={'small'}
            title={t(
              fullscreen ? 'devices.terminal.exitFullscreen' : 'devices.terminal.fullscreen',
            )}
            onClick={toggleFullscreen}
          />
          <ActionIcon
            disabled={restartDisabled}
            icon={RotateCwIcon}
            size={'small'}
            title={t('devices.terminal.restart')}
            onClick={onRestart}
          />
        </Flexbox>
        <div {...stylex.props(styles.body)}>{children}</div>
        <Flexbox horizontal {...stylex.props(styles.statusBar)}>
          <Flexbox horizontal align={'center'} gap={6}>
            <span {...stylex.props(styles.dot, styles[connection])} />
            <Text fontSize={11} type={'secondary'}>
              {t(STATUS_KEY[connection])}
            </Text>
          </Flexbox>
          {size && <span {...stylex.props(styles.size)}>{size}</span>}
        </Flexbox>
      </div>
    );
  },
);

TerminalWindow.displayName = 'TerminalWindow';

export default TerminalWindow;
