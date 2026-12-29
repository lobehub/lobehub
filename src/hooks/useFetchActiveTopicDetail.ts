import { useEffect } from 'react';
import useSWR from 'swr';

import { runsOnGo } from '@/helpers/agentHarness';
import { scmKeys } from '@/libs/swr/keys';
import { scmService } from '@/services/scm';
import { watchActiveTopicAccess } from '@/services/topic/retirement';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { hasLocalTopicRun } from '@/store/chat/slices/topic/topicDetail';
import { useServerConfigStore } from '@/store/serverConfig';

import { useTurnBinding } from './useTurnBinding';

/**
 * Keep missing details available and discover runs started outside this client.
 * SCM, the `lh` CLI or another device can wake an idle, already-open topic
 * without a frontend send. Re-read its detail until the normal gateway
 * reconnect owns a local operation; that path supplies streaming, the
 * composer's Stop control, and terminal cleanup.
 *
 * Every idle topic listens for run notices. Polling is armed only while a
 * review or CI event can still wake the topic. That check re-runs on entry, on
 * focus, and after each local run, which is when the agent may have opened a
 * pull request.
 */
export const useFetchActiveTopicDetail = () => {
  const [activeAgentId, activeTopicId, isMissingFromList, useFetchTopicDetail] = useChatStore(
    (s) => [
      s.activeAgentId,
      s.activeTopicId,
      !!s.activeTopicId &&
        !s.creatingTopicIds.includes(s.activeTopicId) &&
        !topicSelectors.currentTopics(s)?.some((topic) => topic.id === s.activeTopicId),
      s.useFetchTopicDetail,
    ],
  );
  const isSaved = useChatStore(
    (s) => !!s.activeTopicId && !s.creatingTopicIds.includes(s.activeTopicId),
  );
  const nextOnGo = useTurnBinding(activeAgentId, activeTopicId);
  const nowOnGo = useChatStore(
    (s) => !!s.activeTopicId && runsOnGo(topicSelectors.getTopicById(s.activeTopicId)(s)),
  );
  const persistedTurn = isSaved && (nextOnGo || nowOnGo);
  const gatewayEnabled = useServerConfigStore(
    (s) => !!s.serverConfig.agentGatewayUrl || persistedTurn,
  );
  const idle = useChatStore(
    (s) =>
      !!s.activeTopicId &&
      gatewayEnabled &&
      !s.creatingTopicIds.includes(s.activeTopicId) &&
      !hasLocalTopicRun(s, s.activeTopicId),
  );
  useEffect(() => {
    if (!persistedTurn || !activeTopicId) return;
    return watchActiveTopicAccess(() => {
      const state = useChatStore.getState();
      if (state.activeTopicId !== activeTopicId || state.creatingTopicIds.includes(activeTopicId))
        return;
      // A temporary network failure says nothing about access. A confirmed
      // missing topic is handled by the detail resource for all callers.
      void state.refreshTopicDetail(activeTopicId, true).catch(() => {});
    });
  }, [persistedTurn, activeTopicId]);
  const { data: wakeable } = useSWR(
    idle && activeTopicId ? scmKeys.wakeTarget(activeTopicId) : null,
    () => scmService.hasWakeTarget(activeTopicId!),
    { shouldRetryOnError: false },
  );
  const watch = idle ? (wakeable ? 'poll' : 'notices') : undefined;

  // Revalidate on entry even when a persisted row exists: SCM wakeability does
  // not describe runs already active on the server after a reload. Only SCM
  // wake targets need continued polling once that first read has settled.
  useFetchTopicDetail(isMissingFromList || idle ? activeTopicId : undefined, watch);
};
