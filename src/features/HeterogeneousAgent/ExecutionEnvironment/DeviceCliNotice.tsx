'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Popover, Snippet, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon, ExternalLinkIcon, RefreshCwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { getHeterogeneousAgentClientConfig } from '@/features/HeterogeneousAgent/clientConfig';
import { electronSystemService } from '@/services/electron/system';

import { getDeviceInstallCommands } from './deviceCliStatus';
import { useDeviceCliStatus } from './useDeviceCliStatus';

const styles = stylex.create({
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

/**
 * What stops the agent's CLI from running on a device, with the way to fix it.
 * Renders nothing while the CLI is fine or still being checked: a healthy
 * machine needs no line of its own.
 */
const DeviceCliNotice = ({
  device,
  providerType,
}: {
  device: DeviceListItem;
  providerType: string;
}) => {
  const { t } = useTranslation('setting');
  const { isRedetecting, redetect, state } = useDeviceCliStatus({
    agentType: providerType,
    deviceId: device.deviceId,
  });

  if (state.status !== 'unavailable' && state.status !== 'scanFailed') return null;

  const config = getHeterogeneousAgentClientConfig(providerType);
  const install = config && 'install' in config ? config.install : undefined;
  const signInCommand = config && 'auth' in config ? config.auth.signInCommand : undefined;
  const missing = state.status === 'unavailable';
  const commands =
    missing && install ? getDeviceInstallCommands(install.commands, device.platform) : [];

  return (
    <Flexbox gap={8} {...stylex.props(styles.notice)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon color={cssVar.colorWarning} icon={AlertTriangleIcon} />
        <Text style={{ flex: 1 }}>
          {t(
            missing
              ? 'heterogeneousStatus.device.unavailable'
              : 'heterogeneousStatus.device.scanFailed',
            {
              device: device.friendlyName || device.hostname || device.deviceId,
              name: config?.title || providerType,
            },
          )}
        </Text>
        {state.status === 'scanFailed' && state.reason && (
          <Popover
            placement={'bottomRight'}
            styles={{ content: { maxWidth: 'min(400px, 80vw)' } }}
            trigger={'click'}
            content={
              <Text fontSize={12} {...stylex.props(styles.reason)}>
                {state.reason}
              </Text>
            }
          >
            <Button size={'small'} variant={'text'}>
              {t('heterogeneousStatus.device.showDetails')}
            </Button>
          </Popover>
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
