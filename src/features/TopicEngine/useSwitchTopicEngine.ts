import type { AgentHarness } from '@lobechat/types';
import { confirmModal, toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { hasGoEngine } from '@/helpers/topicHarness';
import { useChatStore } from '@/store/chat';

import { topicEngineStates } from './state';

/** Ends the rounds a switched topic still waits for. */
export const useStopTopicRounds = () => {
  const { t } = useTranslation('topic');
  return useCallback(
    async (topicId: string, operationIds: string[]) => {
      try {
        await useChatStore.getState().stopTopicRounds(topicId, operationIds);
      } catch {
        toast.error(t('engine.stopFailed'));
      }
      topicEngineStates.revalidate(topicId);
    },
    [t],
  );
};

/**
 * Moves a topic to the other engine and says from when on. Nothing is asked first, as it can be
 * moved back. A round that is not over stays on its engine: whoever does not want to wait for it
 * can stop it.
 */
export const useSwitchTopicEngine = () => {
  const { t } = useTranslation(['topic', 'common']);
  const stop = useStopTopicRounds();
  return useCallback(
    async (topicId: string, engine: AgentHarness, onSwitched?: () => unknown) => {
      const isNew = engine === 'go-v1';
      try {
        const state = await useChatStore.getState().switchTopicEngine(topicId, engine);
        topicEngineStates.revalidate(topicId);
        await onSwitched?.();
        if (isNew && !hasGoEngine(getGatewayServerConfig()))
          return void toast.info(t('engine.notDeployed'));
        if (isNew && state.paused) return void toast.info(t('engine.paused'));
        if (state.waitingFor.length === 0)
          return void toast.success(
            t(isNew ? 'engine.switchedToNew' : 'engine.switchedToPrevious'),
          );
        confirmModal({
          cancelText: t('engine.wait'),
          content: t(isNew ? 'engine.waitingForPrevious' : 'engine.waitingForNew'),
          okText: t('engine.stop'),
          onOk: () => stop(topicId, state.waitingFor),
          title: t('engine.waitingTitle'),
        });
      } catch {
        toast.error(t('operationFailed', { ns: 'common' }));
      }
    },
    [stop, t],
  );
};
