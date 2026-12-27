'use client';

import { getHeterogeneousAgentUpdate } from '@lobechat/heterogeneous-agents';
import type { DeviceListItem } from '@lobechat/types';
import { Button, Flexbox, Popover, Snippet, Spin, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowUpCircle } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDeviceRunningSummary } from '@/features/DeviceManager/DeviceActivity/RunningUsers';
import { useCanOperateDevice } from '@/features/DeviceManager/useCanEditDevice';
import { useAgentCliLatestVersion } from '@/store/device';

import { getDeviceCommands, getNewerAgentCliVersion } from './deviceCliStatus';
import { useDeviceAgentCliJob } from './useDeviceAgentCliJob';

const styles = stylex.create({
  details: {
    maxHeight: 200,
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  failed: {
    color: cssVar.colorError,
    fontSize: 13,
  },
  metaText: {
    color: cssVar.colorTextSecondary,
    fontSize: 13,
  },
});

const popoverStyles = { content: { maxWidth: 'min(400px, 80vw)' } };

interface DeviceCliUpdateProps {
  agentType: string;
  device: DeviceListItem;
  displayName: string;
  /** Re-scan the CLI once a job on it ends. */
  onFinish: () => void;
  /** Whether the device's client can update the CLI itself (absent on older clients). */
  updatable?: boolean;
  version?: string;
}

/**
 * The newer release of an agent CLI on a device, next to its version.
 *
 * A device whose client can update the CLI gets a one-click update for anyone
 * who may operate it, held back while topics run there. Older clients, and
 * callers who cannot operate the device, get the commands to run instead.
 * Renders nothing for a CLI that offers no update.
 */
export const DeviceCliUpdate = memo<DeviceCliUpdateProps>(
  ({ agentType, device, displayName, onFinish, updatable, version }) => {
    const { t } = useTranslation('setting');
    const canOperateDevice = useCanOperateDevice();

    const { deviceId } = device;
    const deviceName = device.friendlyName || device.hostname || deviceId;
    const update = getHeterogeneousAgentUpdate(agentType);

    const latestVersion = useAgentCliLatestVersion(update && agentType);
    const newerVersion = getNewerAgentCliVersion(version, latestVersion);
    const canUpdate = !!update && !!updatable && canOperateDevice(device);

    const { endedHere, error, failed, job, start, starting } = useDeviceAgentCliJob({
      action: 'update',
      agentType,
      deviceId,
      enabled: canUpdate,
      onFinish,
    });
    const { data: runningSummary } = useDeviceRunningSummary(canUpdate && !!newerVersion);
    const busy = runningSummary?.some((item) => item.deviceId === deviceId && item.count > 0);

    if (!update) return null;

    if (job?.status === 'running') {
      return (
        <Flexbox horizontal align="center" gap={8}>
          <Spin size="small" style={{ opacity: 0.6 }} />
          <Text {...stylex.props(styles.metaText)}>
            {t('heterogeneousStatus.update.running', { name: displayName })}
          </Text>
        </Flexbox>
      );
    }

    // The updater ran but the CLI stayed put (e.g. its release channel lags
    // npm `latest`): a second click would do the same, so say so instead.
    const upToDate =
      endedHere &&
      job?.action === 'update' &&
      job.status === 'succeeded' &&
      !!job.version &&
      job.version === job.fromVersion;
    // Updated since by hand, or by the CLI itself.
    const outdatedFailure = !!job?.fromVersion && !!version && job.fromVersion !== version;
    const updateCommands = getDeviceCommands(update.commands, device.platform);

    return (
      <>
        {failed && !outdatedFailure && (
          <Flexbox horizontal align="center" gap={4}>
            <Text {...stylex.props(styles.failed)}>{t('heterogeneousStatus.update.failed')}</Text>
            {error && (
              <Popover
                placement={'bottomLeft'}
                styles={popoverStyles}
                trigger={'click'}
                content={
                  <Text fontSize={12} {...stylex.props(styles.details)}>
                    {error}
                  </Text>
                }
              >
                <Button size={'small'} variant={'text'}>
                  {t('heterogeneousStatus.device.showDetails')}
                </Button>
              </Popover>
            )}
          </Flexbox>
        )}
        {upToDate ? (
          <Text {...stylex.props(styles.metaText)}>
            {t('heterogeneousStatus.update.upToDate', { name: displayName })}
          </Text>
        ) : (
          newerVersion &&
          (canUpdate ? (
            <Tooltip
              title={
                busy ? t('heterogeneousStatus.update.busy', { device: deviceName }) : undefined
              }
            >
              {/* A disabled button swallows hover; the wrapper keeps the reason visible. */}
              <span>
                <Button
                  disabled={busy}
                  icon={<ArrowUpCircle size="1em" />}
                  loading={starting}
                  size={'small'}
                  onClick={() => void start()}
                >
                  {t('heterogeneousStatus.update.action', { version: newerVersion })}
                </Button>
              </span>
            </Tooltip>
          ) : (
            updateCommands.length > 0 && (
              <Popover
                placement={'bottomLeft'}
                styles={popoverStyles}
                trigger={'click'}
                content={
                  <Flexbox gap={8}>
                    <Text fontSize={12} type={'secondary'}>
                      {t('heterogeneousStatus.update.desc', { device: deviceName })}
                    </Text>
                    {updateCommands.map((command) => (
                      <Snippet key={command} language={'bash'}>
                        {command}
                      </Snippet>
                    ))}
                  </Flexbox>
                }
              >
                <Button icon={<ArrowUpCircle size="1em" />} size={'small'} variant={'text'}>
                  {t('heterogeneousStatus.update.available', { version: newerVersion })}
                </Button>
              </Popover>
            )
          ))
        )}
      </>
    );
  },
);

DeviceCliUpdate.displayName = 'DeviceCliUpdate';
