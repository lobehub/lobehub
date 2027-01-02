import { describe, expect, it } from 'vitest';

import type { Agent, AgentRuntimeContext, AgentState } from '../../types';
import { AgentRuntime } from '../runtime';

class ChatAgent implements Agent {
  tools = {};
  executors = {};
  modelRuntime = async function* () {
    yield { content: 'summary' };
  };

  async runner(context: AgentRuntimeContext, state: AgentState) {
    if (context.phase === 'user_input') {
      return { payload: { messages: state.messages }, type: 'call_llm' as const };
    }
    return { reason: 'completed' as const, type: 'finish' as const };
  }
}

const userInput = (): AgentRuntimeContext => ({
  phase: 'user_input',
  session: { messageCount: 1, sessionId: 'time-limit-test', status: 'idle', stepCount: 0 },
});

const stateWithDeadline = (deadline: Date, extra: Partial<AgentState> = {}) => ({
  ...AgentRuntime.createInitialState({ operationId: 'time-limit-test' }),
  timeLimit: { deadline: deadline.toISOString(), timeoutMs: 30 * 60 * 1000 },
  ...extra,
});

/**
 * A run with a wall-clock budget wraps up the way it does at `maxSteps`: the
 * first step that starts past the deadline enters force-finish, so the next
 * LLM call writes a summary without tools.
 */
describe('AgentRuntime time limit', () => {
  it('enters force-finish once a step starts past the deadline', async () => {
    const runtime = new AgentRuntime(new ChatAgent());

    const { newState } = await runtime.step(
      stateWithDeadline(new Date(Date.now() - 1000)),
      userInput(),
    );

    expect(newState.forceFinish).toBe(true);
    expect(newState.forceFinishReason).toBe('time_limit');
  });

  it('runs normally before the deadline', async () => {
    const runtime = new AgentRuntime(new ChatAgent());

    const { newState } = await runtime.step(
      stateWithDeadline(new Date(Date.now() + 60_000)),
      userInput(),
    );

    expect(newState.forceFinish).toBeUndefined();
  });

  it('keeps the step limit as the reason when that was hit first', async () => {
    const runtime = new AgentRuntime(new ChatAgent());

    const { newState } = await runtime.step(
      stateWithDeadline(new Date(Date.now() - 1000), {
        forceFinish: true,
        forceFinishReason: 'step_limit',
      }),
      userInput(),
    );

    expect(newState.forceFinishReason).toBe('step_limit');
  });

  it('records the step limit as the reason at maxSteps', async () => {
    const runtime = new AgentRuntime(new ChatAgent());

    const { newState } = await runtime.step(
      { ...AgentRuntime.createInitialState({ maxSteps: 1, operationId: 't' }), stepCount: 1 },
      userInput(),
    );

    expect(newState.forceFinishReason).toBe('step_limit');
  });

  it.each([
    { finishes: undefined, llmCalls: 1, maxLlmCalls: 3 },
    { finishes: true, llmCalls: 2, maxLlmCalls: 3 },
    { finishes: true, llmCalls: 0, maxLlmCalls: 1 },
  ])('keeps the last call of $maxLlmCalls for the answer after $llmCalls', async (limit) => {
    const runtime = new AgentRuntime(new ChatAgent());
    const state = AgentRuntime.createInitialState({
      maxLlmCalls: limit.maxLlmCalls,
      operationId: 't',
    });
    state.usage.llm.apiCalls = limit.llmCalls;

    const { newState } = await runtime.step(state, userInput());

    expect(newState.forceFinish).toBe(limit.finishes);
    expect(newState.forceFinishReason).toBe(limit.finishes && 'step_limit');
  });
});
