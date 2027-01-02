'use client';

import type { DeviceListItem } from '@lobechat/types';
import { CopyButton, Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  CableIcon,
  CalendarClockIcon,
  CpuIcon,
  FingerprintIcon,
  GaugeIcon,
  HardDriveIcon,
  HeartPulseIcon,
  LayersIcon,
  MemoryStickIcon,
  ServerIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { formatSize } from '@/utils/format';

import { DetailCard, detailStyles, EmptyValue, InfoRow, StatCard } from './DetailCard';
import DeviceHealth, { HealthLegend } from './DeviceHealth';
import { LOAD_THRESHOLDS } from './DeviceHealth/format';
import { useDeviceMetricSeries } from './DeviceHealth/shared';
import { latestUsageView } from './DeviceHealth/viewState';

/**
 * Monitoring tab of the device detail page: the current readings, the health
 * history and the raw facts about the connection. The overview only says
 * whether any of this needs a look.
 */
const DeviceMonitoring = ({ device }: { device: DeviceListItem }) => {
  const { t } = useTranslation('setting');
  const { data, error } = useDeviceMetricSeries(device.deviceId, device.scope);
  const usage = latestUsageView({ data, error });
  const latest = usage.loading ? null : usage.latest;

  const channels = device.channels ?? [];
  const newest = data?.points.at(-1);
  const cores = data?.cpuCount ?? null;
  const memoryTotal = data?.memoryTotalBytes ?? null;
  const memoryUsed = newest?.memoryUsedBytes ?? null;
  const diskTotal = data?.diskTotalBytes ?? null;
  const diskUsed = newest?.diskUsedBytes ?? null;

  return (
    <Flexbox gap={16}>
      <div {...stylex.props(detailStyles.statGrid)}>
        <StatCard
          detail={cores ? t('devices.detail.cores', { count: cores }) : undefined}
          icon={CpuIcon}
          loading={usage.loading}
          title={t('devices.card.cpuUsage')}
          value={latest?.cpuPercent}
        />
        <StatCard
          icon={MemoryStickIcon}
          loading={usage.loading}
          title={t('devices.card.memoryUsage')}
          value={latest?.memoryPercent}
          detail={
            memoryUsed !== null && memoryTotal
              ? `${formatSize(memoryUsed)} / ${formatSize(memoryTotal)}`
              : undefined
          }
        />
        <StatCard
          icon={GaugeIcon}
          loading={usage.loading}
          thresholds={LOAD_THRESHOLDS}
          title={t('devices.detail.loadUsage')}
          value={latest?.loadPercent}
          detail={
            newest?.load1 !== null && newest?.load1 !== undefined && cores
              ? `${newest.load1.toFixed(2)} / ${t('devices.detail.cores', { count: cores })}`
              : undefined
          }
        />
        {!usage.loading && usage.reportsDisk && (
          <StatCard
            icon={HardDriveIcon}
            title={t('devices.card.diskUsage')}
            value={latest?.diskPercent}
            detail={
              diskUsed !== null && diskTotal
                ? `${formatSize(diskUsed)} / ${formatSize(diskTotal)}`
                : undefined
            }
          />
        )}
      </div>

      <DetailCard extra={<HealthLegend />} icon={HeartPulseIcon} title={t('devices.health.title')}>
        <DeviceHealth deviceId={device.deviceId} scope={device.scope} />
      </DetailCard>

      <DetailCard icon={CableIcon} padded={false} title={t('devices.detail.details')}>
        <InfoRow icon={FingerprintIcon} label={t('devices.detail.deviceId')}>
          <span title={device.deviceId} {...stylex.props(detailStyles.code)}>
            {device.deviceId}
          </span>
          <CopyButton content={device.deviceId} size={'small'} />
        </InfoRow>
        <InfoRow icon={ServerIcon} label={t('devices.card.hostname')}>
          {device.hostname ? (
            <span title={device.hostname} {...stylex.props(detailStyles.code)}>
              {device.hostname}
            </span>
          ) : (
            <EmptyValue />
          )}
        </InfoRow>
        <InfoRow icon={LayersIcon} label={t('devices.detail.architecture')}>
          {device.architecture ? <Text>{device.architecture}</Text> : <EmptyValue />}
        </InfoRow>
        <InfoRow icon={CableIcon} label={t('devices.detail.connections')}>
          {channels.length > 0 ? <Text>{channels.length}</Text> : <EmptyValue />}
        </InfoRow>
        <InfoRow icon={CalendarClockIcon} label={t('devices.detail.lastConnected')}>
          <Text>{dayjs(channels[0]?.connectedAt ?? device.lastSeen).fromNow()}</Text>
        </InfoRow>
      </DetailCard>
    </Flexbox>
  );
};

export default DeviceMonitoring;
