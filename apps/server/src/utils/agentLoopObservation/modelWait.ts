import type { ModelWaitChange } from '@lobechat/types';
import { isModelWaitStage } from '@lobechat/types';

import { getAgentLoopObservers, notifyObserver } from './registry';
import { emitOperationLog } from './stepLog';

/** Logs that a model keeps a run waiting, or no longer does, and counts the first. */
export const noteModelWait = (
  change: ModelWaitChange & {
    model: string;
    operationId: string;
    provider: string;
    stepIndex: number;
  },
) => {
  const { at: _at, since: _since, state, ...rest } = change;
  if (isModelWaitStage(state))
    notifyObserver(getAgentLoopObservers().modelWait, { provider: change.provider, stage: state });
  emitOperationLog({ event: 'agent.model_wait', state, ...rest });
};
