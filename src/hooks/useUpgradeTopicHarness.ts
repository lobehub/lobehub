import { confirmModal, toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { hasGoEngine } from '@/helpers/topicHarness';
import { useChatStore } from '@/store/chat';
import { harnessRefusal } from '@/utils/harnessChangeError';

/** Asks before a topic moves to the new engine: it never goes back. */
export const useUpgradeTopicHarness = () => {
  const { t } = useTranslation(['topic', 'common']);
  return useCallback(
    (topicId: string, onUpgraded?: () => unknown) =>
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t(
          hasGoEngine(getGatewayServerConfig())
            ? 'actions.confirmNewHarness'
            : 'actions.confirmNewHarnessNotDeployed',
        ),
        okText: t('actions.useNewHarness'),
        onOk: async () => {
          try {
            await useChatStore.getState().updateTopicMetadata(topicId, { harness: 'go-v1' });
            await onUpgraded?.();
          } catch (error) {
            toast.error(
              harnessRefusal(error) === 'paused'
                ? t('actions.newHarnessPaused')
                : t('operationFailed', { ns: 'common' }),
            );
          }
        },
        title: t('actions.useNewHarness'),
      }),
    [t],
  );
};
