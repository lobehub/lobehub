import { confirmModal } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';

import { useDeviceCardMutations } from '../useDeviceCardMutations';

export const usePublishDeviceToWorkspace = () => {
  const { t } = useTranslation(['setting', 'common']);
  const { setVisibility } = useDeviceCardMutations('workspace');

  return useCallback(
    (deviceId: string, onPublished?: () => void) =>
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: <VisibilityConfirmContent variant={'publish'} />,
        okText: t('devices.visibility.publish'),
        onOk: async () => {
          await setVisibility.mutateAsync({ deviceId, visibility: 'public' });
          onPublished?.();
        },
        title: t('devices.visibility.publishConfirmTitle'),
      }),
    [setVisibility, t],
  );
};
