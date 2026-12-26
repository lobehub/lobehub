import type { DeviceExecutionTarget } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { useDeviceList } from '@/store/device';

interface NamedTarget {
  deviceId?: string;
  /** A name the caller already has, for a device the list may not hold yet. */
  deviceName?: string;
  target?: DeviceExecutionTarget;
}

/** The name a run location goes by in the environment settings, never a raw device id. */
export const useTargetName = () => {
  const { t } = useTranslation(['setting', 'chat']);
  const { data: devices, isConfirmed } = useDeviceList();

  return ({ deviceId, deviceName, target }: NamedTarget): string => {
    switch (target) {
      case 'device': {
        const device = devices?.find((item) => item.deviceId === deviceId);
        return (
          device?.friendlyName ||
          device?.hostname ||
          deviceName ||
          t(
            isConfirmed
              ? 'chat:heteroAgent.executionTarget.unknownDevice'
              : 'chat:heteroAgent.executionTarget.loading',
          )
        );
      }
      case 'sandbox': {
        return t('settingAgent.envPage.modes.sandbox.title');
      }
      case 'local': {
        return t('chat:heteroAgent.executionTarget.local');
      }
      case 'auto': {
        return t('chat:heteroAgent.executionTarget.auto');
      }
      default: {
        return t('chat:heteroAgent.executionTarget.none');
      }
    }
  };
};
