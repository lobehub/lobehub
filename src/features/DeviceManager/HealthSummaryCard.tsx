'use client';

import type { DeviceListItem } from '@lobechat/types';
import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ActivityIcon, ArrowRightIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import { summarizeHealth } from './DeviceHealth/healthSummary';
import { USAGE_COLOR, useDeviceMetricSeries } from './DeviceHealth/shared';
import { loadHint } from './deviceLoadHint';
import { formatLoadReadings } from './DeviceLoadMeter';

const styles = stylex.create({
  root: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
});

interface HealthSummaryCardProps {
  device: DeviceListItem;
  onOpenMonitoring: () => void;
}

/**
 * How the machine is doing, as one sentence: busy right now, or fine with the
 * busy stretches of the last hours counted. The numbers and charts behind it
 * are one click away on the Monitoring tab. Only a connected machine has a
 * "now" to describe.
 */
const HealthSummaryCard = ({ device, onOpenMonitoring }: HealthSummaryCardProps) => {
  const { t } = useTranslation('setting');
  const online = (device.channels ?? []).length > 0;
  const { data } = useDeviceMetricSeries(device.deviceId, device.scope, online);
  const summary = online ? summarizeHealth(data) : null;
  if (!summary) return null;

  const busy = summary.kind === 'busy';
  const title = busy ? t('devices.healthSummary.busy') : t('devices.healthSummary.calm');
  const desc = busy
    ? formatLoadReadings(loadHint(summary.usage)?.readings ?? [], (key) => t(key))
    : summary.busyPeriods === 0
      ? t('devices.healthSummary.neverBusy', { hours: summary.windowHours })
      : t('devices.healthSummary.busyPeriods', {
          count: summary.busyPeriods,
          hours: summary.windowHours,
          minutes: summary.busyMinutes,
        });

  return (
    <Flexbox horizontal align={'center'} className={stylex.props(styles.root).className} gap={12}>
      <Icon
        icon={ActivityIcon}
        style={{ color: busy ? USAGE_COLOR[summary.level] : cssVar.colorSuccess, flex: 'none' }}
      />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text weight={500}>{title}</Text>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {desc}
        </Text>
      </Flexbox>
      <Button
        icon={<Icon icon={ArrowRightIcon} />}
        iconPosition={'end'}
        size={'small'}
        variant={'text'}
        onClick={onOpenMonitoring}
      >
        {t('devices.detail.tabs.monitoring')}
      </Button>
    </Flexbox>
  );
};

export default HealthSummaryCard;
