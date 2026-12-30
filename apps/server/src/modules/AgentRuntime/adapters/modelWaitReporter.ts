import type { ModelWaitData } from '@lobechat/agent-gateway-client';
import type { ModelWaitChange } from '@lobechat/types';
import { isModelWaitStage } from '@lobechat/types';

import { redisService } from '@/server/services/redis';
import { MODEL_WAIT_RENEW_MS } from '@/server/services/redis/modelWait';
import { noteModelWait } from '@/server/utils/agentLoopObservation';

import type { RuntimeExecutorContext } from '../context';
import { log } from '../executorHelpers';
import type { ModelWaitWatch } from './modelWaitNotice';
import { watchModelWait } from './modelWaitNotice';

interface ReportModelWaitInput extends Pick<
  Parameters<typeof watchModelWait>[0],
  'isDocument' | 'outputSize'
> {
  ctx: Pick<RuntimeExecutorContext, 'operationId' | 'stepIndex' | 'streamManager'>;
  llmCallId: string;
  model: string;
  provider: string;
}

export interface ModelWaitReport extends Pick<ModelWaitWatch, 'wrote'> {
  /** The request is over. Resolves once nobody is told any more that it waits. Never rejects. */
  close: () => Promise<void>;
}

/** Watches a model request and tells the clients of the run, the log and the metrics. */
export const reportModelWait = ({
  ctx: { operationId, stepIndex, streamManager },
  llmCallId,
  model,
  provider,
  ...request
}: ReportModelWaitInput): ModelWaitReport => {
  let renewal: ReturnType<typeof setInterval> | undefined;
  // One after the other: a slow write must not bring back what a later one took away.
  let work = Promise.resolve();
  const then = (task: () => Promise<unknown>) => {
    work = work.then(task).then(
      () => undefined,
      // Whoever waits is only told less. The request itself goes on.
      (error) => log('[%s] a model wait could not be told: %O', operationId, error),
    );
  };

  const tell = (change: Pick<ModelWaitChange, 'at' | 'since' | 'state'>) => {
    const { state } = change;
    const told = { ...change, elapsedMs: change.at - change.since, llmCallId };
    clearInterval(renewal);
    noteModelWait({ ...told, model, operationId, provider, stepIndex });

    // Stored first, so that whoever missed the event finds it.
    if (isModelWaitStage(state)) {
      const store = () => redisService.modelWait.set(operationId, { ...told, state });
      then(store);
      renewal = setInterval(() => then(store), MODEL_WAIT_RENEW_MS);
      renewal.unref?.();
    } else then(() => redisService.modelWait.clear(operationId));

    const data: ModelWaitData = { modelWait: told, phase: 'model_wait' };
    then(() =>
      streamManager.publishStreamEvent(operationId, { data, stepIndex, type: 'step_complete' }),
    );
  };

  const watch = watchModelWait({ ...request, onChange: tell });
  return {
    close: () => {
      watch.close();
      return work;
    },
    wrote: watch.wrote,
  };
};
