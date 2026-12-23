import type { DeviceExecutionTarget } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { useDeviceList } from '@/store/device';

/** The name a run location goes by in the environment settings. */
export const useTargetName = () => {
  const { t } = useTranslation(['setting', 'chat']);
  const { data: devices } = useDeviceList();

  return ({ deviceId, target }: { deviceId?: string; target?: DeviceExecutionTarget }): string => {
    switch (target) {
      case 'device': {
        const device = devices?.find((item) => item.deviceId === deviceId);
        return device?.friendlyName || device?.hostname || deviceId || '';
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
