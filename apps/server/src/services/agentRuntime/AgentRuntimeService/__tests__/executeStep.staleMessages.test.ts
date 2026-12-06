import type { AgentState } from '@lobechat/agent-runtime';
import { describe, expect, it, vi } from 'vitest';

import { runAndReconcileStep } from '../executeStep/runStep';
import { shouldContinueExecution } from '../stepPolicy';

const refreshed = [{ content: 'tool result', id: 'tool-1', role: 'tool' }];

/** A step whose tool batch skipped its re-read (T-15307), ending in `status`. */
const runStepEndingIn = async (status: AgentState['status'], interrupted = false) => {
  const newState = {
    messages: [{ content: '', id: 'assistant-1', role: 'assistant' }],
    messagesStale: true,
    status,
  } as unknown as AgentState;
  const deps = {
    coordinator: {
      isInterrupted: vi.fn().mockResolvedValue(interrupted),
      loadAgentStatus: vi.fn().mockResolvedValue(undefined),
    },
    parkForClientLlm: vi.fn().mockResolvedValue(undefined),
    refreshMessagesFromDB: vi.fn().mockResolvedValue(refreshed),
    shouldContinueExecution,
  };
  const runtime = {
    step: vi.fn().mockResolvedValue({
      events: [],
      newState,
      nextContext: { phase: 'tools_batch_result' },
    }),
  };

  const { stepResult } = await runAndReconcileStep(deps as any, {
    currentContext: undefined,
    currentState: { status: 'running' } as AgentState,
    forcedFinishState: undefined,
    operationId: 'op-1',
    resumedClientLlmWait: undefined,
    runtime: runtime as any,
    stepIndex: 1,
  });
  return { deps, newState: stepResult.newState };
};

describe('runAndReconcileStep stale messages (T-15307)', () => {
  it('leaves a continuing step to the next step entry read', async () => {
    const { deps, newState } = await runStepEndingIn('running');

    expect(deps.refreshMessagesFromDB).not.toHaveBeenCalled();
    expect(newState.messagesStale).toBe(true);
  });

  it('refreshes the list when the step parks for approval', async () => {
    const { deps, newState } = await runStepEndingIn('waiting_for_human');

    expect(deps.refreshMessagesFromDB).toHaveBeenCalledTimes(1);
    expect(newState.messages).toEqual(refreshed);
    expect(newState.messagesStale).toBeUndefined();
  });

  it('refreshes the list when a Stop landed during the step', async () => {
    const { deps, newState } = await runStepEndingIn('running', true);

    expect(deps.refreshMessagesFromDB).toHaveBeenCalledTimes(1);
    expect(newState.status).toBe('interrupted');
    expect(newState.messages).toEqual(refreshed);
  });
});
