import { toast } from '@lobehub/ui';
import type { TFunction } from 'i18next';

import { getManagedDeviceWakeRefusal, type ManagedDeviceWakeRefusal } from './reconnectDevice';

/** Where a refused wake sends the owner: device time and the running-machine limit live here. */
export const MANAGED_DEVICE_USAGE_PATH = '/settings/usage';

const messageKeys = {
  funds: 'heteroAgent.executionTarget.wakeNoDeviceTime',
  quota: 'heteroAgent.executionTarget.wakeRunningLimit',
} as const;

/**
 * Tell the user a wake did not happen: a plain failure, or a refusal they can
 * act on (`funds`, `quota`) with the way to do so.
 */
export const showManagedDeviceWakeRefusal = (
  refusal: ManagedDeviceWakeRefusal | undefined,
  t: TFunction<'chat'>,
  navigate: (path: string) => void,
) => {
  if (!refusal) {
    toast.error(t('heteroAgent.executionTarget.wakeFailed'));
    return;
  }

  toast.error({
    actions: [
      {
        label: t('heteroAgent.executionTarget.wakeUpgradeAction'),
        onClick: () => navigate(MANAGED_DEVICE_USAGE_PATH),
      },
    ],
    duration: 8000,
    title: t(messageKeys[refusal]),
  });
};

export const showManagedDeviceWakeError = (
  error: unknown,
  t: TFunction<'chat'>,
  navigate: (path: string) => void,
) => showManagedDeviceWakeRefusal(getManagedDeviceWakeRefusal(error), t, navigate);
