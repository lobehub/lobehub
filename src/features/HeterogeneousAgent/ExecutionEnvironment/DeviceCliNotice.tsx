'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Popover, Snippet, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCanOperateDevice } from '@/features/DeviceManager/useCanEditDevice';
import { getHeterogeneousAgentClientConfig } from '@/features/HeterogeneousAgent/clientConfig';
import { electronSystemService } from '@/services/electron/system';

import { getDeviceCommands } from './deviceCliStatus';
import { useDeviceAgentCliJob } from './useDeviceAgentCliJob';
import { useDeviceCliStatus } from './useDeviceCliStatus';

const styles = stylex.create({
  installed: { backgroundColor: cssVar.colorSuccessBg },
  notice: {
    backgroundColor: cssVar.colorWarningBg,
    borderRadius: cssVar.borderRadius,
    paddingBlock: 8,
    paddingInline: 12,
  },
  reason: {
    maxHeight: 200,
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
});

const openExternal = (url: string) => {
  const opened = isDesktop
    ? electronSystemService.openExternalLink(url)
    : Promise.resolve(window.open(url, '_blank', 'noopener,noreferrer'));
  opened.catch(console.error);
};

const Details = ({ children }: { children: string }) => {
  const { t } = useTranslation('setting');
  return (
    <Popover
      placement={'bottomRight'}
      styles={{ content: { maxWidth: 'min(400px, 80vw)' } }}
      trigger={'click'}
      content={
        <Text fontSize={12} {...stylex.props(styles.reason)}>
          {children}
        </Text>
      }
    >
      <Button size={'small'} variant={'text'}>
        {t('heterogeneousStatus.device.showDetails')}
      </Button>
    </Popover>
  );
};

/**
 * What stops the agent's CLI from running on a device, with the way to fix it:
 * one click where the device can install the CLI itself, the commands to run
 * there otherwise. Renders nothing while the CLI is fine or still being
 * checked: a healthy machine needs no line of its own, except right after an
 * install, when signing in is still left to do.
 *
 * Key it by device and agent: it remembers the install it just finished.
 */
const DeviceCliNotice = ({
  device,
  providerType,
}: {
  device: DeviceListItem;
  providerType: string;
}) => {
  const { t } = useTranslation('setting');
  const canOperateDevice = useCanOperateDevice();
  const [installed, setInstalled] = useState(false);
  const { isRedetecting, redetect, state } = useDeviceCliStatus({
    agentType: providerType,
    deviceId: device.deviceId,
  });

  const missing = state.status === 'unavailable';
  const installable = missing && !!state.installable && canOperateDevice(device);
  const { canInstall, error, failed, isLoading, job, start, starting } = useDeviceAgentCliJob({
    action: 'install',
    agentType: providerType,
    deviceId: device.deviceId,
    enabled: installable,
    onFinish: (finished) => {
      setInstalled(finished?.status === 'succeeded');
      redetect();
    },
  });

  const config = getHeterogeneousAgentClientConfig(providerType);
  const install = config && 'install' in config ? config.install : undefined;
  const signInCommand = config && 'auth' in config ? config.auth.signInCommand : undefined;
  const params = {
    device: device.friendlyName || device.hostname || device.deviceId,
    name: config?.title || providerType,
  };

  if (state.status === 'available' && installed) {
    return (
      <Flexbox gap={4} {...stylex.props(styles.notice, styles.installed)}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Icon color={cssVar.colorSuccess} icon={CheckCircle2Icon} />
          <Text style={{ flex: 1 }}>{t('heterogeneousStatus.install.done', params)}</Text>
        </Flexbox>
        {signInCommand && (
          <Text fontSize={12} type={'secondary'}>
            {t('heterogeneousStatus.install.signIn', { ...params, command: signInCommand })}
          </Text>
        )}
      </Flexbox>
    );
  }

  if (state.status !== 'unavailable' && state.status !== 'scanFailed') return null;

  // Also covers the scan after an install, so "not found" does not flash up in between.
  if (missing && (job?.status === 'running' || (installed && isRedetecting))) {
    return (
      <Flexbox gap={4} {...stylex.props(styles.notice)}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Spin size={'small'} />
          <Text style={{ flex: 1 }}>{t('heterogeneousStatus.install.running', params)}</Text>
        </Flexbox>
        <Text fontSize={12} type={'secondary'}>
          {t('heterogeneousStatus.install.runningDesc')}
        </Text>
      </Flexbox>
    );
  }

  const owner = device.enroller?.fullName || device.enroller?.username;
  const askOwner = installable && canInstall === false;
  // The commands are the way in when the device cannot install the CLI itself, or just failed to.
  const showsCommands =
    missing && !askOwner && (!installable || failed || (canInstall === undefined && !isLoading));
  const commands =
    showsCommands && install ? getDeviceCommands(install.commands, device.platform) : [];

  return (
    <Flexbox gap={8} {...stylex.props(styles.notice)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon color={cssVar.colorWarning} icon={AlertTriangleIcon} />
        <Text style={{ flex: 1 }}>
          {t(
            missing
              ? 'heterogeneousStatus.device.unavailable'
              : 'heterogeneousStatus.device.scanFailed',
            params,
          )}
        </Text>
        {state.status === 'scanFailed' && state.reason && <Details>{state.reason}</Details>}
        {canInstall && installable && (
          <Button
            icon={<Icon icon={DownloadIcon} />}
            loading={starting}
            size={'small'}
            type={'primary'}
            onClick={() => void start()}
          >
            {t(failed ? 'heterogeneousStatus.install.retry' : 'heterogeneousStatus.install.action')}
          </Button>
        )}
        <ActionIcon
          aria-label={t('heterogeneousStatus.redetect')}
          disabled={isRedetecting}
          icon={RefreshCwIcon}
          loading={isRedetecting}
          size={'small'}
          title={t('heterogeneousStatus.redetect')}
          onClick={redetect}
        />
      </Flexbox>
      {askOwner && (
        <Text fontSize={12} type={'secondary'}>
          {owner
            ? t('heterogeneousStatus.install.askOwner', { ...params, owner })
            : t('heterogeneousStatus.install.askWorkspaceOwner', params)}
        </Text>
      )}
      {canInstall && installable && !failed && (
        <Text fontSize={12} type={'secondary'}>
          {t('heterogeneousStatus.install.desc', params)}
        </Text>
      )}
      {missing && failed && !askOwner && (
        <Flexbox horizontal align={'center'} gap={4} wrap={'wrap'}>
          <Text fontSize={12} type={'danger'}>
            {t('heterogeneousStatus.install.failed', params)}
          </Text>
          {error && <Details>{error}</Details>}
        </Flexbox>
      )}
      {commands.map((command) => (
        <Snippet key={command} language={'bash'}>
          {command}
        </Snippet>
      ))}
      {commands.length > 0 && install && (
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
          <Text fontSize={12} type={'secondary'}>
            {signInCommand &&
              t('heterogeneousStatus.device.afterInstall', { command: signInCommand })}
          </Text>
          <Button
            icon={<Icon icon={ExternalLinkIcon} />}
            size={'small'}
            variant={'text'}
            onClick={() => openExternal(install.docsUrl)}
          >
            {t('heterogeneousStatus.device.openDocs')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default DeviceCliNotice;
