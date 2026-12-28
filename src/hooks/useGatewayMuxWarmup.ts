import { useEffect } from 'react';

import { hasGoEngine } from '@/helpers/topicHarness';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';

/**
 * Open the per-user gateway socket on app entry instead of on the first send,
 * so the session's first run never pays the WebSocket handshake on its critical
 * path. Waits for the signed-in user state so the mux can mint its token, and
 * re-runs when the gateway protocol arrives with the server config.
 *
 * `warmupGatewayMux` re-checks the deployment capability itself — this only
 * decides when to ask. Go is dialled once an agent that starts topics there is loaded;
 * otherwise only with a topic that runs there (see `useTopicRunEvents`).
 */
export const useGatewayMuxWarmup = (): void => {
  const isReady = useUserStore((s) => s.isUserStateInit && !!s.isSignedIn);
  const enabled = useServerConfigStore((s) => s.serverConfig.agentGatewayProtocol === 2);
  const deployed = useServerConfigStore((s) => hasGoEngine(s.serverConfig));
  const hasGoAgent = useAgentStore((s) =>
    Object.values(s.agentMap).some((agent) => agent?.chatConfig?.newTopicHarness === 'go-v1'),
  );
  const usesGo = deployed && hasGoAgent;
  const warmupGatewayMux = useChatStore((s) => s.warmupGatewayMux);

  useEffect(() => {
    if (isReady && enabled) warmupGatewayMux();
  }, [isReady, enabled, warmupGatewayMux]);

  useEffect(() => {
    if (isReady && usesGo) warmupGatewayMux('go-v1');
  }, [isReady, usesGo, warmupGatewayMux]);
};
