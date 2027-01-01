'use client';

import type { DeviceScope, DeviceVisibility } from '@lobechat/types';
import { Button, DropdownMenu, Icon, Tag } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ChevronDownIcon, CloudIcon, MonitorDownIcon, PlusIcon, TerminalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useManagedDeviceCreateAction } from '@/business/client/hooks/useManagedDeviceCreateAction';

interface AddDeviceMenuProps {
  /** Open the enrollment wizard on one of its methods. */
  onConnect: (tab?: 'cli' | 'desktop', visibility?: DeviceVisibility) => void;
  scope: DeviceScope;
  /** Workspace scope: the visibility pool a new device joins. */
  visibility?: DeviceVisibility;
}

/**
 * The one way to add a device: another computer through the desktop app, a
 * server through the command line, or a cloud machine where the deployment
 * offers them. Workspace machines are headless, so that pool skips the
 * desktop app.
 */
const AddDeviceMenu = ({ onConnect, scope, visibility }: AddDeviceMenuProps) => {
  const { t } = useTranslation('setting');
  const isWorkspace = scope === 'workspace';
  const cloud = useManagedDeviceCreateAction({
    scope,
    visibility: isWorkspace ? 'public' : undefined,
  });

  const items = [
    ...(isWorkspace
      ? []
      : [
          {
            desc: t('devices.addDevice.desktop.desc'),
            icon: <Icon icon={MonitorDownIcon} />,
            key: 'desktop',
            label: t('devices.addDevice.desktop.title'),
            onClick: () => onConnect('desktop'),
          },
        ]),
    {
      desc: t('devices.addDevice.cli.desc'),
      icon: <Icon icon={TerminalIcon} />,
      key: 'cli',
      label: t('devices.addDevice.cli.title'),
      onClick: () => onConnect('cli', visibility),
    },
    ...(cloud
      ? [
          {
            desc: t('devices.addDevice.cloud.desc'),
            extra: cloud.locked ? (
              <Tag size={'small'}>{t('devices.addDevice.upgrade')}</Tag>
            ) : undefined,
            icon: <Icon icon={CloudIcon} />,
            key: 'cloud',
            label: t('devices.addDevice.cloud.title'),
            onClick: cloud.open,
          },
        ]
      : []),
  ];

  return (
    <DropdownMenu items={items} placement={'bottomRight'}>
      {/* The menu trigger's open-state wash would turn a primary button blank. */}
      <Button
        icon={<Icon icon={PlusIcon} />}
        style={{ background: cssVar.colorPrimary }}
        variant={'primary'}
      >
        {t('devices.addDevice.button')}
        <Icon icon={ChevronDownIcon} />
      </Button>
    </DropdownMenu>
  );
};

export default AddDeviceMenu;
