'use client';

import type { DeviceListItem } from '@lobechat/types';
import { Flexbox, Icon, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import {
  ActivityIcon,
  FolderIcon,
  InfoIcon,
  LockIcon,
  SquareTerminalIcon,
  TerminalIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import ManagedDeviceConnectTab, {
  hasManagedDeviceConnectTab,
} from '@/business/client/features/ManagedDeviceConnectTab';

import { type DetailTab, resolveDetailTab } from './detailTabs';
import DeviceDetailHeader from './DeviceDetailHeader';
import DeviceFolders from './DeviceFolders';
import DeviceMonitoring from './DeviceMonitoring';
import DeviceOverview from './DeviceOverview';
import DeviceTerminal from './DeviceTerminal';
import { useCanEditDevice, useCanOperateDevice } from './useCanEditDevice';
import { useDeviceUpdate } from './useDeviceUpdate';

interface DeviceDetailProps {
  device: DeviceListItem;
  /**
   * The row was confirmed by the server this session. A row restored from
   * storage may be stale, and edits merge into it (the full `workingDirs` list,
   * the drafts below), so it stays read-only until confirmed.
   */
  isConfirmed: boolean;
  isCurrent?: boolean;
  onBack: () => void;
}

/**
 * Full-page device detail — the second level of the device settings routes
 * (`/settings/devices/:sub`, `/:slug/settings/devices/:sub`). The overview
 * keeps to what a person acts on; the monitoring charts, the folders and the
 * terminal each have a tab.
 */
const DeviceDetail = memo<DeviceDetailProps>(({ device, isConfirmed, isCurrent, onBack }) => {
  const { t } = useTranslation(['setting', 'device']);
  // Permission alone drives the read-only hint; confirmation only defers edits.
  const isEditableRow = useCanEditDevice()(device);
  const canEdit = isEditableRow && isConfirmed;
  const canOperate = useCanOperateDevice()(device) && isConfirmed;
  const update = useDeviceUpdate(device);
  // The active tab lives in `?tab=` so a view can be linked, reloaded and
  // reached with Back; other params are kept.
  const showConnectTab = hasManagedDeviceConnectTab;
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = resolveDetailTab(searchParams.get('tab'), {
    canOperate,
    showConnect: showConnectTab,
  });
  const setTab = (next: DetailTab) =>
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === 'overview') params.delete('tab');
        else params.set('tab', next);
        return params;
      },
      { replace: true },
    );

  return (
    <Flexbox gap={24}>
      <DeviceDetailHeader
        canEdit={canEdit}
        canOperate={canOperate}
        device={device}
        isCurrent={isCurrent}
        update={update}
        onBack={onBack}
        onOpenTerminal={() => setTab('terminal')}
      />

      <Tabs
        activeKey={tab}
        items={[
          {
            icon: <Icon icon={InfoIcon} />,
            key: 'overview',
            label: t('devices.detail.tabs.overview'),
          },
          {
            icon: <Icon icon={FolderIcon} />,
            key: 'files',
            label: t('devices.detail.tabs.files'),
          },
          {
            icon: <Icon icon={ActivityIcon} />,
            key: 'monitoring',
            label: t('devices.detail.tabs.monitoring'),
          },
          ...(showConnectTab
            ? [
                {
                  icon: <Icon icon={TerminalIcon} />,
                  key: 'connect',
                  label: t('devices.detail.tabs.connect'),
                },
              ]
            : []),
          ...(canOperate
            ? [
                {
                  icon: <Icon icon={SquareTerminalIcon} />,
                  key: 'terminal',
                  label: t('devices.detail.tabs.terminal'),
                },
              ]
            : []),
        ]}
        onChange={(key) => setTab(key as DetailTab)}
      />

      <Flexbox gap={20}>
        {/* Visible hint when the caller can't mutate the row — explains why the
            fields below are read-only without the user needing to try and hit a
            403. Only renders for workspace devices that aren't the caller's own
            enrollment (personal scope is always editable). */}
        {!isEditableRow && (
          <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 12 }}>
            <Icon icon={LockIcon} style={{ color: cssVar.colorTextTertiary }} />
            <Text fontSize={12} type={'secondary'}>
              {t(
                device.visibility === 'public'
                  ? 'workspaceSetting.devices.readonlyHintPublic'
                  : 'workspaceSetting.devices.readonlyHint',
              )}
            </Text>
          </Flexbox>
        )}

        {tab === 'overview' && (
          <DeviceOverview
            canEdit={canEdit}
            canOperate={canOperate}
            device={device}
            isCurrent={isCurrent}
            onOpenMonitoring={() => setTab('monitoring')}
          />
        )}

        {tab === 'monitoring' && <DeviceMonitoring device={device} />}

        {tab === 'connect' && showConnectTab && <ManagedDeviceConnectTab device={device} />}

        {tab === 'terminal' && <DeviceTerminal device={device} />}

        {tab === 'files' && (
          <DeviceFolders canEdit={canEdit} device={device} isCurrent={isCurrent} update={update} />
        )}
      </Flexbox>
    </Flexbox>
  );
});

DeviceDetail.displayName = 'DeviceDetail';

export default DeviceDetail;
