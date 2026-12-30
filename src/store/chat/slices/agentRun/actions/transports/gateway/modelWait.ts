import type { AgentStreamEvent, ModelWaitData } from '@lobechat/agent-gateway-client';
import type { ModelWait, ModelWaitChange } from '@lobechat/types';
import { isModelWaitStage } from '@lobechat/types';

import type { ModelWaitNotice } from '@/store/chat/slices/operation/types';
import type { ChatStore } from '@/store/chat/store';

/** The change a `step_complete` of this phase brings, or undefined for any other event. */
export const modelWaitChange = ({ data, type }: Pick<AgentStreamEvent, 'data' | 'type'>) => {
  if (type !== 'step_complete' || data?.phase !== 'model_wait') return;
  return (data as ModelWaitData).modelWait as ModelWaitChange | undefined;
};

/** What was read of a run, as the event that a window which was away has missed. */
export const modelWaitEvent = (
  operationId: string,
  modelWait: ModelWait | ModelWaitChange,
): AgentStreamEvent => ({
  data: { modelWait, phase: 'model_wait' },
  operationId,
  stepIndex: 0,
  timestamp: modelWait.at,
  type: 'step_complete',
});

/**
 * The gateway of the previous engine forgets what it relayed while a model is silent, so a socket
 * that was away asks the server what it may have missed. The view of a Go turn has it already.
 */
export const rereadModelWait = (
  operationId: string,
  client: { on: (event: 'connected', listener: () => void) => unknown },
  emit: (event: AgentStreamEvent) => void,
  read: () => Promise<{ modelWait?: ModelWait }>,
) => {
  let wasConnected = false;
  client.on('connected', () => {
    if (wasConnected)
      // A run that is over, or a server that is away, has others who notice.
      void read().then(
        ({ modelWait }) => modelWait && emit(modelWaitEvent(operationId, modelWait)),
        () => undefined,
      );
    wasConnected = true;
  });
};

/**
 * Shows on the operation of a run that its model keeps it waiting. The server decides that: this
 * only puts its news in order, by the clock of the server. A notice can arrive again, or after what
 * already ended it, because a window that reconnects or reads a snapshot gets some news twice.
 */
export const createModelWaitTracker = (
  get: () => ChatStore,
  target: () => [operationId: string | undefined, messageId: string | undefined],
) => {
  /** When the newest news is from, the current request, and its newest output. */
  let newsAt = 0;
  let requestAt = 0;
  let outputAt = 0;
  let shown: ModelWaitNotice | undefined;

  const show = (next: ModelWaitNotice | undefined) => {
    const [operationId] = target();
    if (!operationId || shown === next) return;
    shown = next;
    get().updateOperationMetadata(operationId, { modelWait: next });
  };

  const apply = ({ at, elapsedMs, state }: ModelWaitChange) => {
    const isNotice = isModelWaitStage(state);
    if (at < Math.max(newsAt, requestAt)) return;
    if (isNotice && state !== 'too_slow' && at < outputAt) return;

    // The same one again, read later. It lasted longer by then.
    const known = at === newsAt ? shown?.startedAt : undefined;
    newsAt = at;
    const [, messageId] = target();
    if (!isNotice || !messageId) return show(undefined);
    show({
      messageId,
      stage: state,
      startedAt: Math.min(known ?? Infinity, Date.now() - elapsedMs),
    });
  };

  return (event: Pick<AgentStreamEvent, 'data' | 'timestamp' | 'type'>) => {
    const change = modelWaitChange(event);
    if (change) return apply(change);

    // The answer itself ends a notice too, in case the news of it was lost.
    const { timestamp, type } = event;
    if (type === 'stream_chunk') {
      outputAt = Math.max(outputAt, timestamp);
      if (shown && shown.stage !== 'too_slow' && timestamp > newsAt) show(undefined);
    } else if (type === 'stream_start' || type === 'stream_end') {
      requestAt = Math.max(requestAt, timestamp);
      if (timestamp > newsAt) show(undefined);
    }
  };
};
