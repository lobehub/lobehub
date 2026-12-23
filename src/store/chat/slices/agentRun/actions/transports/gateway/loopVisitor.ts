import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { throttle } from 'es-toolkit';

import type { ChatStore } from '@/store/chat/store';

import type { ConnectGatewayParams } from './gatewayConnection';
import { LoopText } from './loopText';

const REFRESH_INTERVAL_MS = 300;

/**
 * A share visitor follows a go-v1 run through the transcript alone: the text is
 * streamed, and every other change is only a cue to read the messages the
 * visitor may see. The run's private view and its executions stay with the owner.
 */
export const createVisitorLoop = (
  get: () => ChatStore,
  { localOperationId, topicId }: Pick<ConnectGatewayParams, 'localOperationId' | 'topicId'>,
  emit: (event: AgentStreamEvent) => void,
) => {
  const text = new LoopText();
  const refresh = throttle(() => {
    const context = localOperationId ? get().operations?.[localOperationId]?.context : undefined;
    void get()
      .refreshMessages({ ...context, topicId })
      .catch((error) => console.error('[Gateway] Visitor transcript refresh failed:', error));
  }, REFRESH_INTERVAL_MS);

  return (event: AgentStreamEvent): void => {
    if (event.type === 'tool_execute' || event.type === 'llm_execute') return;
    if (event.type === 'loop_view') {
      refresh();
      return;
    }
    // A chunk whose prefix was missed is dropped. The committed message, which
    // the next cue brings in, carries the whole text.
    text.forward(event, emit);
  };
};
