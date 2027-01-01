'use client';

import type { DeviceListItem } from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  CableIcon,
  CalendarClockIcon,
  CpuIcon,
  FolderIcon,
  HardDriveIcon,
  LayersIcon,
  type LucideIcon,
  MemoryStickIcon,
  MessagesSquareIcon,
  MonitorIcon,
  PowerIcon,
  ServerIcon,
  UserIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { formatSize } from '@/utils/format';

import { DeviceRunningSummaryValue } from './DeviceActivity/RunningUsers';
import { LOAD_THRESHOLDS } from './DeviceHealth/format';
import { useDeviceMetricSeries } from './DeviceHealth/shared';
import UsageMeter, { UsageMeterGroup, UsageMeterSkeleton } from './DeviceHealth/UsageMeter';
import { latestUsageView } from './DeviceHealth/viewState';
import { buildDeviceHoverSummary } from './deviceHoverSummary';
import { getDeviceIcon } from './getDeviceIcon';
import {
  getManagedDeviceStatus,
  managedStatusLabelKey,
  presenceDotColor,
} from './managedDeviceStatus';

const styles = stylex.create({
  code: {
    overflow: 'hidden',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  container: { width: '300px', paddingBlockStart: '4px', paddingBlockEnd: '8px' },
  row: {
    paddingBlock: '4px',
    paddingInline: '8px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  sectionBar: { flexShrink: 0, width: '3px', height: '14px', borderRadius: '2px' },
  sectionTitle: {
    paddingBlock: '6px',
    paddingInline: '8px',
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
  },
  usage: { paddingBlock: '4px', paddingInline: '8px' },
  value: { overflow: 'hidden', minWidth: '0', color: cssVar.colorText, textAlign: 'end' },
});

const Section = ({ color, title }: { color: string; title: string }) => (
  <Flexbox
    horizontal
    align={'center'}
    className={stylex.props(styles.sectionTitle).className}
    gap={8}
  >
    <div className={stylex.props(styles.sectionBar).className} style={{ background: color }} />
    <span>{title}</span>
  </Flexbox>
);

const InfoRow = ({
  children,
  icon,
  label,
}: {
  children?: ReactNode;
  icon: LucideIcon;
  label: string;
}) => (
  <Flexbox
    horizontal
    align={'center'}
    className={stylex.props(styles.row).className}
    gap={16}
    justify={'space-between'}
  >
    <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
      <Icon icon={icon} />
      <span>{label}</span>
    </Flexbox>
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.value).className}
      gap={6}
      justify={'flex-end'}
    >
      {children ?? <Text type={'secondary'}>—</Text>}
    </Flexbox>
  </Flexbox>
);

interface DeviceHoverPanelProps {
  device: DeviceListItem;
}

/**
 * A device's details at a glance, shown beside its row in the execution
 * environment picker: live state and resource usage first (what decides
 * whether to run there), each in its own group, then the machine's specs. A read-only digest of the detail page's
 * overview, reading the same metric series so opening one warms the other.
 */
const DeviceHoverPanel = ({ device }: DeviceHoverPanelProps) => {
  const { t } = useTranslation('setting');

  // The series also carries the specs (cores, memory), so fetch it for offline
  // devices too; only an online device's last reading is shown as its load.
  const { data, error } = useDeviceMetricSeries(device.deviceId, device.scope);
  const usage = latestUsageView({ data, error });
  const summary = buildDeviceHoverSummary(device, data);
  const { online } = summary;
  const managedStatus = getManagedDeviceStatus(device);

  return (
    <Flexbox className={stylex.props(styles.container).className}>
      <Section color={cssVar.colorSuccess} title={t('devices.detail.runtime')} />
      <InfoRow icon={PowerIcon} label={t('devices.detail.status')}>
        <span
          style={{
            background: presenceDotColor(managedStatus, online),
            borderRadius: '50%',
            flex: 'none',
            height: 6,
            width: 6,
          }}
        />
        <span>
          {managedStatus
            ? t(managedStatusLabelKey[managedStatus])
            : summary.onlineUnknown
              ? t('devices.status.checking')
              : online
                ? t('devices.status.online')
                : t('devices.status.offline')}
        </span>
      </InfoRow>
      {online && (
        <InfoRow icon={CableIcon} label={t('devices.detail.connections')}>
          {summary.connections}
        </InfoRow>
      )}
      <InfoRow icon={CalendarClockIcon} label={t('devices.detail.lastConnected')}>
        {dayjs(summary.lastConnectedAt).fromNow()}
      </InfoRow>
      {online && (
        <InfoRow icon={MessagesSquareIcon} label={t('devices.card.runningTopics')}>
          <DeviceRunningSummaryValue deviceId={device.deviceId} />
        </InfoRow>
      )}
      {online && (
        <>
          <Section color={cssVar.colorWarning} title={t('devices.detail.usage')} />
          <div {...stylex.props(styles.usage)}>
            {usage.loading ? (
              <UsageMeterGroup loading>
                {/* CPU, memory and load: the rows a Linux / macOS device always shows. */}
                <UsageMeterSkeleton />
                <UsageMeterSkeleton />
                <UsageMeterSkeleton />
              </UsageMeterGroup>
            ) : (
              <UsageMeterGroup>
                <UsageMeter label={t('devices.card.cpuUsage')} value={usage.latest?.cpuPercent} />
                <UsageMeter
                  label={t('devices.card.memoryUsage')}
                  value={usage.latest?.memoryPercent}
                />
                {usage.reportsLoad && (
                  <UsageMeter
                    label={t('devices.detail.loadUsage')}
                    thresholds={LOAD_THRESHOLDS}
                    value={usage.latest?.loadPercent}
                  />
                )}
                {usage.reportsDisk && (
                  <UsageMeter
                    label={t('devices.card.diskUsage')}
                    value={usage.latest?.diskPercent}
                  />
                )}
              </UsageMeterGroup>
            )}
          </div>
        </>
      )}

      <Section color={cssVar.colorInfo} title={t('devices.detail.specs')} />
      <InfoRow icon={MonitorIcon} label={t('devices.detail.os')}>
        {summary.platformLabel ? (
          <>
            <span style={{ display: 'flex', flex: 'none' }}>
              {getDeviceIcon(device.platform, '1em')}
            </span>
            <span>{summary.platformLabel}</span>
          </>
        ) : undefined}
      </InfoRow>
      <InfoRow icon={LayersIcon} label={t('devices.detail.architecture')}>
        {summary.architecture}
      </InfoRow>
      <InfoRow icon={CpuIcon} label={t('devices.detail.cpu')}>
        {summary.cores ? t('devices.detail.cores', { count: summary.cores }) : undefined}
      </InfoRow>
      <InfoRow icon={MemoryStickIcon} label={t('devices.detail.memory')}>
        {summary.memoryTotalBytes ? formatSize(summary.memoryTotalBytes) : undefined}
      </InfoRow>
      {summary.diskTotalBytes && (
        <InfoRow icon={HardDriveIcon} label={t('devices.detail.disk')}>
          {formatSize(summary.diskTotalBytes)}
        </InfoRow>
      )}
      <InfoRow icon={ServerIcon} label={t('devices.card.hostname')}>
        {summary.hostname ? (
          <span {...stylex.props(styles.code)} title={summary.hostname}>
            {summary.hostname}
          </span>
        ) : undefined}
      </InfoRow>
      <InfoRow icon={FolderIcon} label={t('devices.card.workingDir')}>
        {summary.workingDir ? (
          <span {...stylex.props(styles.code)} title={summary.workingDir}>
            {summary.workingDir}
          </span>
        ) : undefined}
      </InfoRow>
      {summary.enrollerName !== undefined && (
        <InfoRow icon={UserIcon} label={t('workspaceSetting.devices.enrolledByLabel')}>
          <Text ellipsis fontSize={12}>
            {summary.enrollerName ?? t('workspaceSetting.devices.unknownEnroller')}
          </Text>
        </InfoRow>
      )}
    </Flexbox>
  );
};

export default DeviceHoverPanel;
