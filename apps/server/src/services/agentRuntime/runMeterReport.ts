import type {
  FinishAgentRunMeterParams,
  SignalAgentRunMeterParams,
} from '@/business/server/agent-run/runMeter';
import { finishAgentRunMeter, signalAgentRunMeter } from '@/business/server/agent-run/runMeter';

/**
 * Tells the run meter an operation ended. For the terminal paths that settle a
 * row without `CompletionLifecycle.dispatchHooks`, which reports the others.
 * Never throws, and repeating it for an ended operation is harmless.
 */
export const endRunMeter = async (params: FinishAgentRunMeterParams): Promise<void> => {
  try {
    await finishAgentRunMeter(params);
  } catch (error) {
    console.error('[runMeter] finish report failed', { error, operationId: params.operationId });
  }
};

/** Tells the run meter what an operation is doing. Never throws. */
export const signalRunMeter = async (params: SignalAgentRunMeterParams): Promise<void> => {
  try {
    await signalAgentRunMeter(params);
  } catch (error) {
    console.error('[runMeter] signal failed', { error, operationId: params.operationId });
  }
};
