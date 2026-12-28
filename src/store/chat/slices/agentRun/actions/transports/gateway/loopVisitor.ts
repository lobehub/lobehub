import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { throttle } from 'es-toolkit';

import type { ChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import type { ConnectGatewayParams } from './gatewayConnection';
import { parseLoopEvent } from './loopProjection';
import { LoopText } from './loopText';

const REFRESH_INTERVAL_MS = 300;

/**
 * A share visitor follows a go-v1 run through the transcript alone: the text is
 * streamed, and every other change is only a cue to read the messages the
 * visitor may see. The run's private view and its executions stay with the owner.
 * `onParked` tells that the run waits for this visitor.
 */
export const createVisitorLoop = (
  get: () => ChatStore,
  {
    localOperationId,
    operationId,
    topicId,
  }: Pick<ConnectGatewayParams, 'localOperationId' | 'operationId' | 'topicId'>,
  emit: (event: AgentStreamEvent) => void,
  onParked: () => void,
) => {
  const text = new LoopText();
  let waits = false;
  const asks = (key: string) =>
    get().dbMessagesMap[key]?.some(
      ({ pluginIntervention: asked }) =>
        asked?.status === 'pending' && asked.operationId === operationId,
    );
  const refresh = throttle(() => {
    const context = localOperationId ? get().operations?.[localOperationId]?.context : undefined;
    void get()
      .refreshMessages({ ...context, topicId })
      .then(() => {
        if (waits && context && asks(messageMapKey({ ...context, topicId } as never))) onParked();
      })
      .catch((error) => console.error('[Gateway] Visitor transcript refresh failed:', error));
  }, REFRESH_INTERVAL_MS);

  return (event: AgentStreamEvent): void => {
    if (event.type === 'tool_execute' || event.type === 'llm_execute') return;
    if (event.type === 'loop_view') {
      const change = parseLoopEvent(event.data);
      if (change?.kind === 'turn.updated')
        waits = (change.payload as { status?: string } | null)?.status === 'waiting';
      refresh();
      return;
    }
    // A chunk whose prefix was missed is dropped. The committed message, which
    // the next cue brings in, carries the whole text.
    text.forward(event, emit);
  };
};
