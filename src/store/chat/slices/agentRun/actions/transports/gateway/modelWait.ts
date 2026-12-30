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

/** What was read can be older than what arrived in the meantime. */
export const newerModelWait = (read: ModelWaitChange, known?: ModelWaitChange) =>
  known && known.at > read.at ? known : read;

/** The event that takes a notice back which is over, but nobody said so. */
export const modelWaitOver = (notice: ModelWaitChange): ModelWaitChange => ({
  ...notice,
  at: notice.at + 1,
  state: 'resumed',
});

/**
 * The gateway of the previous engine forgets what it relayed while a model is silent, so a socket
 * that was away asks the server what it may have missed: that a wait began, or that it is over. The
 * view of a Go turn has both already.
 */
export const rereadModelWait = (
  operationId: string,
  client: {
    on: ((event: 'connected', listener: () => void) => unknown) &
      ((event: 'agent_event', listener: (event: AgentStreamEvent) => void) => unknown);
  },
  emit: (event: AgentStreamEvent) => void,
  /** `null` is no wait, and nothing at all is an answer that does not know. */
  read: () => Promise<{ modelWait?: ModelWait | null }>,
  initial?: ModelWait | null,
) => {
  let last: ModelWaitChange | undefined;
  let wasConnected = false;
  const tell = (change: ModelWaitChange) => {
    last = newerModelWait(change, last);
    emit(modelWaitEvent(operationId, change));
  };

  if (initial) tell(initial);
  client.on('agent_event', (event) => {
    if (!event.operationId || event.operationId === operationId)
      last = modelWaitChange(event) ?? last;
  });
  client.on('connected', () => {
    const before = last;
    if (wasConnected)
      void read().then(
        ({ modelWait }) => {
          if (modelWait) tell(modelWait);
          // What arrived during the read is newer than its answer.
          else if (modelWait === null && before && before === last) tell(modelWaitOver(before));
        },
        // A run that is over, or a server that is away, has others who notice.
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
