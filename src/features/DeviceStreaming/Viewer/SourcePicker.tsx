import { Flexbox, Select, type SelectOptions, Text } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStylish } from '@/styles/electron';

import type { ViewerSnapshot } from './client/ViewerClient';
import { DISPLAY_SOURCE, isDesktopValue, type SimulatorEntry } from './client/viewerState';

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

/**
 * What the viewer streams: the Mac's main display, or one of its Simulators (a shut-down one boots
 * on selection). Lives in the title bar; disabled until the publisher has listed its sources.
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
      : [{ label: t('streaming.source.groupMac'), options: [desktop] }];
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
