'use client';

import { Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { useTranslation } from 'react-i18next';

import type { HealthUsage } from './DeviceHealth/buildHealthTimeline';
import { formatPercent, usageLevel } from './DeviceHealth/format';
import { usageTextColor } from './DeviceHealth/shared';
import { loadHint } from './deviceLoadHint';
import { formatLoadReadings } from './DeviceLoadMeter';

interface DeviceLoadTextProps {
  diskPercent: number | null;
  usage: HealthUsage;
}

/**
 * The machine's CPU and memory as numbers under its status, in the level's
 * color once either runs high — what decides which computer to send a run to.
 * The hover adds load and disk.
 */
const DeviceLoadText = ({ diskPercent, usage }: DeviceLoadTextProps) => {
  const { t } = useTranslation('setting');
  const hint = loadHint(usage);
  if (!hint) return null;

  const shown = hint.readings.filter((reading) => reading.metric !== 'load');
  const tooltip = [
    formatLoadReadings(hint.readings, (key) => t(key)),
    ...(diskPercent !== null ? [`${t('devices.health.disk')} ${formatPercent(diskPercent)}`] : []),
  ].join(' · ');

  return (
    <Tooltip title={tooltip}>
      <Text
        ellipsis
        fontSize={12}
        style={{ color: cssVar.colorTextTertiary, fontVariantNumeric: 'tabular-nums' }}
      >
        {shown.map((reading, i) => {
          const level = usageLevel(reading.value);
          return (
            <span key={reading.metric}>
              {i > 0 && ' · '}
              <span
                style={level && level !== 'normal' ? { color: usageTextColor(level) } : undefined}
              >
                {`${t(reading.metric === 'cpu' ? 'devices.health.cpu' : 'devices.health.memory')} ${formatPercent(reading.value)}`}
              </span>
            </span>
          );
        })}
      </Text>
    </Tooltip>
  );
};

export default DeviceLoadText;
