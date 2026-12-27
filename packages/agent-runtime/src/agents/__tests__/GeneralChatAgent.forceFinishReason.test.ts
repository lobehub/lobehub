import { describe, expect, it } from 'vitest';

import { type AgentRuntimeContext, type AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

/** A force-finished run reports which limit started the wrap-up. */
describe('GeneralChatAgent force-finish reason', () => {
  const createAgent = () =>
    new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'test-session',
    });

  const createMockState = (overrides?: Partial<AgentState>): AgentState => ({
    operationId: 'test-session',
    status: 'running',
    messages: [],
    toolManifestMap: {},
    stepCount: 0,
    usage: {
      llm: { apiCalls: 0, processingTimeMs: 0, tokens: { input: 0, output: 0, total: 0 } },
      tools: { totalCalls: 0, totalTimeMs: 0, byTool: [] },
      humanInteraction: {
        approvalRequests: 0,
        promptRequests: 0,
        selectRequests: 0,
        totalWaitingTimeMs: 0,
      },
    },
    cost: {
      calculatedAt: new Date().toISOString(),
      currency: 'USD',
      llm: { byModel: [], currency: 'USD', total: 0 },
      tools: { byTool: [], currency: 'USD', total: 0 },
      total: 0,
    },
    createdAt: new Date().toISOString(),
    lastModified: new Date().toISOString(),
    ...overrides,
  });

  const createMockContext = (
    phase: AgentRuntimeContext['phase'],
    payload?: any,
  ): AgentRuntimeContext => ({
    phase,
    payload,
    session: {
      sessionId: 'test-session',
      messageCount: 0,
      status: 'running',
      stepCount: 0,
    },
  });

  const textReply = () =>
    createMockContext('llm_result', {
      hasToolsCalling: false,
      parentMessageId: 'msg-1',
      toolsCalling: [],
    });

  const unresolvedToolCall = () =>
    createMockContext('llm_result', {
      hasToolsCalling: true,
      parentMessageId: 'msg-1',
      result: {
        content: '',
        tool_calls: [
          { function: { arguments: '{}', name: 'activateTools' }, id: 't1', type: 'function' },
        ],
      },
      toolsCalling: [],
    });

  it('finishes a time-limited run with the timeout reason', async () => {
    const result = await createAgent().runner(
      textReply(),
      createMockState({ forceFinish: true, forceFinishReason: 'time_limit' }),
    );

    expect(result).toEqual({
      reason: 'timeout',
      reasonDetail: 'Force finish: LLM produced final text response after its time limit',
      type: 'finish',
    });
  });

  it('keeps the max-steps reason for a step-limited run', async () => {
    const result = await createAgent().runner(
      textReply(),
      createMockState({ forceFinish: true, forceFinishReason: 'step_limit' }),
    );

    expect(result).toMatchObject({ reason: 'max_steps_completed' });
  });

  it('names the time limit when the wrap-up still asks for tools', async () => {
    const result = await createAgent().runner(
      unresolvedToolCall(),
      createMockState({ forceFinish: true, forceFinishReason: 'time_limit' }),
    );

    expect(result).toEqual({
      reason: 'timeout',
      reasonDetail: 'LLM returned 1 unresolvable tool_calls after its time limit: activateTools',
      type: 'finish',
    });
  });
});
