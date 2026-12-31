import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, DropdownMenu, Flexbox, Icon, Text } from '@lobehub/ui';
import { AppWindowIcon, CheckIcon, MonitorIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStylish } from '@/styles/electron';

import type { ViewerClient, ViewerSnapshot } from './client/ViewerClient';
import {
  DISPLAY_SOURCE,
  isDesktopValue,
  streamsWindows,
  toSourceValue,
} from './client/viewerState';

const ACTION_SIZE = { blockSize: 28, size: ICON_SIZE.md };

interface WindowPickerProps {
  onSelect: (value: string) => void;
  snapshot: ViewerSnapshot;
  viewer: ViewerClient;
}

/**
 * While the desktop is streamed: its windows, listed afresh each time the menu opens, to stream one
 * on its own, and the whole desktop to go back to. Absent for a publisher without single windows.
 */
const WindowPicker = memo<WindowPickerProps>(({ onSelect, snapshot, viewer }) => {
  const { t } = useTranslation('device');
  const { connection, sources, streaming, windows } = snapshot;
  if (connection === 'ended' || !isDesktopValue(streaming) || !streamsWindows(sources)) return null;

  const current = (value: string) => (value === streaming ? <Icon icon={CheckIcon} /> : undefined);
  const windowItems = !windows
    ? [{ disabled: true, key: 'loading', label: t('streaming.window.loading') }]
    : windows.length === 0
      ? [{ disabled: true, key: 'empty', label: t('streaming.window.empty') }]
      : windows.map((window) => {
          const value = toSourceValue({ kind: 'window', windowId: window.id });
          return {
            extra: current(value),
            key: value,
            label: (
              <Flexbox gap={2} style={{ maxWidth: 360, minWidth: 0 }}>
                <Text ellipsis>{window.title || window.app}</Text>
                {window.title && (
                  <Text ellipsis fontSize={12} type={'secondary'}>
                    {window.app}
                  </Text>
                )}
              </Flexbox>
            ),
            onClick: () => onSelect(value),
          };
        });

  return (
    <DropdownMenu
      placement={'bottomLeft'}
      items={[
        {
          extra: current(DISPLAY_SOURCE),
          icon: <Icon icon={MonitorIcon} />,
          key: DISPLAY_SOURCE,
          label: t('streaming.window.desktop'),
          onClick: () => onSelect(DISPLAY_SOURCE),
        },
        { type: 'divider' },
        ...windowItems,
      ]}
      onOpenChange={(open) => {
        if (open) viewer.listWindows();
      }}
    >
      <ActionIcon
        active={streaming !== DISPLAY_SOURCE}
        className={electronStylish.nodrag}
        icon={AppWindowIcon}
        size={ACTION_SIZE}
        title={t('streaming.window.title')}
        tooltipProps={{ placement: 'bottom' }}
      />
    </DropdownMenu>
  );
});

WindowPicker.displayName = 'StreamWindowPicker';

export default WindowPicker;
