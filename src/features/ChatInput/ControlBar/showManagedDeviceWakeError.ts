import { toast } from '@lobehub/ui';
import type { TFunction } from 'i18next';

import { getManagedDeviceWakeRefusal } from './reconnectDevice';

const messageKeys = {
  funds: 'heteroAgent.executionTarget.wakeNoDeviceTime',
  quota: 'heteroAgent.executionTarget.wakeRunningLimit',
} as const;

export const showManagedDeviceWakeError = (
  error: unknown,
  t: TFunction<'chat'>,
  navigate: (path: string) => void,
) => {
  const refusal = getManagedDeviceWakeRefusal(error);
  if (!refusal) {
    toast.error(t('heteroAgent.executionTarget.wakeFailed'));
    return;
  }

  toast.error({
    actions: [
      {
        label: t('heteroAgent.executionTarget.wakeUpgradeAction'),
        onClick: () => navigate('/settings/usage'),
      },
    ],
    duration: 8000,
    title: t(messageKeys[refusal]),
  });
};
