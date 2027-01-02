import { Flexbox, Select, type SelectOptions, Text } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStylish } from '@/styles/electron';

import type { ViewerSnapshot } from './client/ViewerClient';
import {
  type AndroidEntry,
  androidValue,
  desktopGroupKey,
  DISPLAY_SOURCE,
  isDesktopValue,
  type SimulatorEntry,
} from './client/viewerState';

interface SourcePickerProps {
  onSelect: (value: string) => void;
  simulatorsOnly?: boolean;
  snapshot: ViewerSnapshot;
}

const SimulatorLabel = memo<{ booting: boolean; simulator: SimulatorEntry }>(
  ({ booting, simulator }) => {
    const { t } = useTranslation('device');
    const state = booting
      ? t('streaming.source.booting')
      : simulator.state === 'booted'
        ? undefined
        : t(
            simulator.state === 'booting'
              ? 'streaming.source.booting'
              : 'streaming.source.shutdown',
          );
    return (
      <Flexbox horizontal align={'baseline'} gap={6} style={{ minWidth: 0 }}>
        <Text ellipsis>{simulator.name}</Text>
        <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
          {state ? `${simulator.runtime} · ${state}` : simulator.runtime}
        </Text>
      </Flexbox>
    );
  },
);

SimulatorLabel.displayName = 'StreamSimulatorLabel';

const AndroidLabel = memo<{ phone: AndroidEntry }>(({ phone }) => {
  const { t } = useTranslation('device');
  const state =
    phone.state === 'unauthorized'
      ? t('streaming.source.unauthorized')
      : phone.state === 'offline'
        ? t('streaming.source.offline')
        : undefined;
  return (
    <Flexbox horizontal align={'baseline'} gap={6} style={{ minWidth: 0 }}>
      <Text ellipsis>{phone.model}</Text>
      {state && (
        <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
          {state}
        </Text>
      )}
    </Flexbox>
  );
});

AndroidLabel.displayName = 'StreamAndroidLabel';

/**
 * What the viewer streams: the computer's main display, one of its Simulators (a shut-down one boots on
 * selection) or an Android phone plugged into it. Lives in the title bar; disabled until the
 * publisher has listed its sources. A phone that has not allowed USB debugging is listed but disabled.
 */
const SourcePicker = memo<SourcePickerProps>(({ onSelect, simulatorsOnly, snapshot }) => {
  const { t } = useTranslation('device');
  const { boot, connection, selected, sources } = snapshot;

  const options = useMemo<SelectOptions>(() => {
    if (!sources) return [];
    const desktop = {
      disabled: !sources.display.available,
      label: sources.display.available
        ? t('streaming.source.desktop')
        : `${t('streaming.source.desktop')} · ${t('streaming.source.unavailable')}`,
      title: sources.display.reason,
      value: DISPLAY_SOURCE,
    };
    const groups: SelectOptions = simulatorsOnly
      ? []
      : [{ label: t(desktopGroupKey(sources)), options: [desktop] }];
    if (sources.simulators.length > 0) {
      groups.push({
        label: t('streaming.source.groupSimulators'),
        options: sources.simulators.map((simulator) => ({
          label: (
            <SimulatorLabel
              booting={boot?.state === 'booting' && boot.udid === simulator.udid}
              simulator={simulator}
            />
          ),
          title: `${simulator.name} · ${simulator.runtime}`,
          value: simulator.udid,
        })),
      });
    }
    const phones = simulatorsOnly ? [] : (sources.android ?? []);
    if (phones.length > 0) {
      groups.push({
        label: t('streaming.source.groupAndroid'),
        options: phones.map((phone) => ({
          disabled: phone.state !== 'device',
          label: <AndroidLabel phone={phone} />,
          title: phone.model,
          value: androidValue(phone.serial),
        })),
      });
    }
    return groups;
  }, [boot, simulatorsOnly, sources, t]);

  return (
    <Select
      className={electronStylish.nodrag}
      disabled={!sources || connection === 'ended'}
      options={options}
      placeholder={t('streaming.source.placeholder')}
      popupMatchSelectWidth={false}
      size={'small'}
      style={{ maxWidth: 280, minWidth: 120, width: '100%' }}
      value={isDesktopValue(selected) ? DISPLAY_SOURCE : (selected ?? null)}
      variant={'borderless'}
      onChange={(value) => {
        if (typeof value === 'string') onSelect(value);
      }}
    />
  );
});

SourcePicker.displayName = 'StreamSourcePicker';

export default SourcePicker;
