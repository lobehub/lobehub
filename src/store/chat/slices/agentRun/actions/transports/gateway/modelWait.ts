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
 * The newest news of a run, whether it was sent, replayed or read. It tells what a read of the run
 * means, since nobody may have said that a notice is over.
 */
export class LatestModelWait {
  #latest?: ModelWaitChange;

  /** The same one again changes nothing. */
  note(change?: ModelWaitChange) {
    if (change && !(this.#latest && change.at <= this.#latest.at)) this.#latest = change;
  }

  /**
   * To be called before the read. Gives what its answer changes: `null` is no wait, and nothing at
   * all is an answer that does not know. What came during the read is newer than no wait.
   */
  reading() {
    const before = this.#latest;
    return (read?: ModelWait | null) => {
      const isOver = read === null && before && before === this.#latest;
      const change: ModelWaitChange | undefined =
        read ?? (isOver ? { ...before, at: before.at + 1, state: 'resumed' } : undefined);
      this.note(change);
      return change;
    };
  }
}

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
  read: () => Promise<{ modelWait?: ModelWait | null }>,
  initial?: ModelWait | null,
) => {
  const latest = new LatestModelWait();
  let wasConnected = false;
  const tell = (change?: ModelWaitChange) => {
    if (change) emit(modelWaitEvent(operationId, change));
  };

  tell(latest.reading()(initial));
  client.on('agent_event', (event) => {
    if (!event.operationId || event.operationId === operationId)
      latest.note(modelWaitChange(event));
  });
  client.on('connected', () => {
    const answered = latest.reading();
    if (wasConnected)
      void read().then(
        ({ modelWait }) => tell(answered(modelWait)),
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
