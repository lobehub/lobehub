import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { useDeviceEngine } from '@/hooks/useLoopBinding';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { deviceSelectors, loopDeviceSelectors, useDeviceStore } from '@/store/device';

/** A restored panel must wait for the topic's binding before it opens a shell. */
export function useCurrentTerminal() {
  const agentId = useChatStore((s) => s.activeAgentId);
  const topicId = useChatStore((s) => s.activeTopicId);
  const engine = useDeviceEngine(agentId, topicId);
  // The desktop panel can mount outside the server config provider.
  const dual = !!getGatewayServerConfig()?.goAgentGatewayUrl;
  const knownTopic = useChatStore((s) => !topicId || !!topicSelectors.getTopicById(topicId)(s));
  const knownAgent = useAgentStore((s) => !agentId || !!s.agentMap[agentId]);
  const ready = !dual || (topicId ? knownTopic : knownAgent);
  const hasDevice = useDeviceStore(
    engine ? loopDeviceSelectors.hasTerminalTarget : deviceSelectors.hasTerminalTarget,
  );
  return { engine, hasDevice: ready && hasDevice, ready };
}
