import { ABANDONED_OPERATION_ERROR_PREFIX } from '@lobechat/const/goal';
import {
  AgentRuntimeErrorType,
  type ChatMessageError,
  type ILobeAgentRuntimeErrorType,
  type LoopContext,
} from '@lobechat/types';

import { formatErrorForState } from '@/server/modules/AgentRuntime/formatErrorForState';

import { budgetFeedback } from './budgetFeedback';
import type { LoopState } from './state';

type Failure = { message: string; type?: ILobeAgentRuntimeErrorType };

/** The reasons this engine ends a turn for, with the error type of the same
 * situation in the previous engine. Without one it is a generic runtime error. */
const failures: Record<string, Failure> = {
  action_rejected: { message: 'The requested tool action is no longer authorized.' },
  budget: { message: 'The agent reached its execution budget.' },
  dependency_failed: { message: 'A required tool action did not complete successfully.' },
  invalid_context: {
    message: 'The agent could not prepare the model input.',
    type: AgentRuntimeErrorType.ContextEnginePipelineError,
  },
  invalid_tool: {
    message: 'The model returned a tool request that could not be validated.',
  },
  plan_changed: { message: 'The execution settings changed during a model request.' },
  required_material: {
    message:
      'A required attachment or instruction is unavailable. Check access or choose a compatible model.',
    type: AgentRuntimeErrorType.ContextEnginePipelineError,
  },
};

/** The run lost its worker or its execution state. Goals and tasks recognize the
 * prefix, and give such a run another attempt. */
export function abandonedError(reason: string): ChatMessageError {
  const message = `${ABANDONED_OPERATION_ERROR_PREFIX} ${reason}`;
  return formatErrorForState({
    body: { message, reason },
    message,
    type: AgentRuntimeErrorType.OperationInactivityTimeout,
  });
}

/** What a failed turn stores. `provider` is the answer of the model provider, in
 * the shape the previous engine stored it. */
export function turnFailure(
  state: Pick<LoopState, 'agentShare' | 'external'>,
  reason: string,
  context?: LoopContext,
  provider?: ChatMessageError,
): ChatMessageError {
  const overflow = reason === 'context_budget';
  if (provider) {
    const type = AgentRuntimeErrorType.ExceededContextWindow;
    if (!overflow || provider.type === type) return provider;
    return formatErrorForState({ body: provider.body, message: provider.message, type });
  }
  if (reason === 'interrupted') return abandonedError(reason);
  const failure: Failure = overflow
    ? {
        message: budgetFeedback(state.agentShare ? undefined : context?.blocked),
        type: AgentRuntimeErrorType.ExceededContextWindow,
      }
    : (failures[reason] ?? { message: 'Model request failed.' });
  return formatErrorForState({
    body: { code: reason },
    message: state.external ? 'External agent execution failed.' : failure.message,
    type: failure.type ?? AgentRuntimeErrorType.AgentRuntimeError,
  });
}
