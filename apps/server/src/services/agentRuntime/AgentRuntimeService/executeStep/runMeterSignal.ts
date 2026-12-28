import type { AgentState } from '@lobechat/agent-runtime';

import { signalRunMeter } from '../../runMeterReport';

/** How often an executing step says its run is still at work. */
export const RUN_METER_SIGNAL_MS = 60_000;

/**
 * Reports the operation as working while this step executes, so a run whose
 * process dies is measured up to its last signal.
 *
 * @returns stops the periodic signal
 */
export const startRunMeterSignal = (userId: string, state: AgentState): (() => void) => {
  const signal = () =>
    void signalRunMeter({ operationId: state.operationId, state: 'working', userId });
  signal();
  const timer = setInterval(signal, RUN_METER_SIGNAL_MS);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
};
