import { describe, expect, it } from 'vitest';

import type { AgentRuntimeContext, AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

const createMockState = (overrides: Partial<AgentState> = {}): AgentState => ({
  cost: {
    calculatedAt: new Date().toISOString(),
    currency: 'USD',
    llm: { byModel: [], currency: 'USD', total: 0 },
    tools: { byTool: [], currency: 'USD', total: 0 },
    total: 0,
  },
  createdAt: new Date().toISOString(),
  lastModified: new Date().toISOString(),
  maxSteps: 100,
  messages: [],
  operationId: 'test-session',
  status: 'running',
  stepCount: 0,
  usage: {
    humanInteraction: {
      approvalRequests: 0,
      promptRequests: 0,
      selectRequests: 0,
      totalWaitingTimeMs: 0,
    },
    llm: { apiCalls: 0, processingTimeMs: 0, tokens: { input: 0, output: 0, total: 0 } },
    tools: { byName: {}, totalCalls: 0, totalTimeMs: 0 },
  },
  ...overrides,
});

const createMockContext = (
  phase: AgentRuntimeContext['phase'],
  payload?: unknown,
): AgentRuntimeContext => ({
  payload,
  phase,
  session: {
    messageCount: 0,
    sessionId: 'test-session',
    status: 'running',
    stepCount: 0,
  },
});

describe('GeneralChatAgent compression loop guard', () => {
  it('should not repeatedly trigger compress_context on small tool turns after an oversized user message', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: {
        enabled: true,
        maxWindowToken: 200_000,
        thresholdRatio: 0.5,
      },
      modelRuntimeConfig: {
        model: 'gpt-4o-mini',
        provider: 'openai',
      },
      operationId: 'test-session',
    });

    const state = createMockState({
      messages: [
        {
          content: 'error log line '.repeat(40_000),
          id: 'user-oversized',
          role: 'user',
        },
        {
          content: 'Checking file',
          id: 'asst-1',
          metadata: { usage: { totalOutputTokens: 1_000 } },
          role: 'assistant',
        },
        {
          content: 'file content ok',
          id: 'tool-1',
          role: 'tool',
          tool_call_id: 'call-1',
        },
      ] as any,
    });

    const result = await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'tool-1' }),
      state,
    );

    expect((result as any).type).toBe('call_llm');
  });
});
