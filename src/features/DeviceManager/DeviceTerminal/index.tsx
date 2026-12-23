'use client';

import type { DeviceListItem } from '@lobechat/types';
import { Button, Empty, Flexbox, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import {
  CloudOffIcon,
  LoaderCircleIcon,
  MonitorOffIcon,
  RotateCwIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import TerminalView from '@/features/ChatTerminal/TerminalView';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';

import { getTerminalAvailability, getTerminalConnection } from './availability';
import TerminalWindow from './TerminalWindow';
import { useDeviceTerminalSession } from './useDeviceTerminalSession';
import { useTerminalGate } from './useTerminalGate';

const styles = stylex.create({
  view: {
    overflow: 'hidden',
    flex: '1',
    minHeight: 0,
    paddingBlock: 10,
    paddingInline: 14,
  },
});

/** The last path segment of a shell binary: `/usr/bin/zsh` → `zsh`. */
const shellName = (shell: string) => shell.split(/[/\\]/).at(-1) || shell;

interface StateProps {
  action?: ReactNode;
  description?: string;
  icon: LucideIcon;
  spin?: boolean;
  title: string;
}

const TerminalState = memo<StateProps>(({ action, description, icon, spin, title }) => (
  <Flexbox align={'center'} flex={1} justify={'center'} padding={24}>
    <Empty
      action={action}
      description={description}
      icon={spin ? undefined : icon}
      image={spin ? <Icon spin icon={icon} size={ICON_DISPLAY_SIZE.sm} /> : undefined}
      title={title}
    />
  </Flexbox>
));

interface DeviceTerminalProps {
  device: DeviceListItem;
}

/**
 * The device detail page's Terminal tab: one interactive shell on the device,
 * reusing the chat terminal's xterm view and device transport. The parent only
 * mounts it for a caller allowed to operate the device; the server checks the
 * same permission on every terminal call.
 */
const DeviceTerminal = memo<DeviceTerminalProps>(({ device }) => {
  const { t } = useTranslation('setting');

  // A sleeping managed cloud device is started as soon as the tab opens, and
  // the shell waits for it to connect.
  const wake = useManagedDeviceWake(device.deviceId);
  const availability = getTerminalAvailability(device, wake.status);

  const gateOpen = useTerminalGate(availability);

  const { reopen, state } = useDeviceTerminalSession({
    deviceId: device.deviceId,
    enabled: gateOpen,
    scope: device.scope,
  });
  const showAvailability = !gateOpen;

  const retryButton = (onClick: () => void) => (
    <Button icon={<Icon icon={RotateCwIcon} />} onClick={onClick}>
      {t('devices.terminal.retry')}
    </Button>
  );

  const renderBody = () => {
    if (showAvailability) return renderAvailability();
    return renderSession();
  };

  const renderAvailability = () => {
    switch (availability) {
      case 'checking': {
        return (
          <TerminalState spin icon={LoaderCircleIcon} title={t('devices.terminal.checking')} />
        );
      }
      case 'waking': {
        return (
          <TerminalState
            spin
            description={t('devices.terminal.wakingDesc')}
            icon={LoaderCircleIcon}
            title={t('devices.terminal.waking')}
          />
        );
      }
      case 'wakeSlow':
      case 'wakeFailed': {
        return (
          <TerminalState
            action={retryButton(wake.retry)}
            icon={CloudOffIcon}
            title={t(
              availability === 'wakeFailed'
                ? 'devices.terminal.wakeFailed'
                : 'devices.terminal.wakeSlow',
            )}
          />
        );
      }
      case 'offline': {
        return (
          <TerminalState
            description={t('devices.terminal.offlineDesc')}
            icon={MonitorOffIcon}
            title={t('devices.terminal.offline')}
          />
        );
      }
      default: {
        return (
          <TerminalState
            description={t('devices.terminal.unsupportedDesc')}
            icon={TriangleAlertIcon}
            title={t('devices.terminal.unsupported')}
          />
        );
      }
    }
  };

  const renderSession = () => {
    switch (state.status) {
      case 'open': {
        return (
          <div {...stylex.props(styles.view)}>
            <TerminalView sessionId={state.sessionId} />
          </div>
        );
      }
      case 'exited': {
        return (
          <TerminalState
            icon={SquareTerminalIcon}
            title={t('devices.terminal.exited')}
            action={
              <Button icon={<Icon icon={SquareTerminalIcon} />} onClick={reopen}>
                {t('devices.terminal.reopen')}
              </Button>
            }
          />
        );
      }
      case 'error': {
        if (state.error === 'unsupported') {
          return (
            <TerminalState
              description={t('devices.terminal.unsupportedDesc')}
              icon={TriangleAlertIcon}
              title={t('devices.terminal.unsupported')}
            />
          );
        }
        return (
          <TerminalState
            action={retryButton(reopen)}
            description={state.error === 'offline' ? t('devices.terminal.offlineDesc') : undefined}
            icon={state.error === 'offline' ? MonitorOffIcon : TriangleAlertIcon}
            title={t(
              state.error === 'offline' ? 'devices.terminal.offline' : 'devices.terminal.failed',
            )}
          />
        );
      }
      default: {
        return (
          <TerminalState spin icon={LoaderCircleIcon} title={t('devices.terminal.connecting')} />
        );
      }
    }
  };

  const connection = getTerminalConnection(gateOpen ? undefined : availability, state);

  const title =
    state.status === 'open'
      ? `${shellName(state.shell)} — ${state.cwd}`
      : t('devices.terminal.title');

  return (
    <Flexbox gap={8}>
      <TerminalWindow
        connection={connection}
        restartDisabled={!gateOpen || state.status === 'opening'}
        sessionId={state.status === 'open' ? state.sessionId : undefined}
        title={title}
        onRestart={reopen}
      >
        {renderBody()}
      </TerminalWindow>
      <Text fontSize={12} type={'secondary'}>
        {t('devices.terminal.hint')}
      </Text>
    </Flexbox>
  );
});

DeviceTerminal.displayName = 'DeviceTerminal';

export default DeviceTerminal;
