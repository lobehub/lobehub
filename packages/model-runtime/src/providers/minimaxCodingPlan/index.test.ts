// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeMinimaxCodingPlanAI } from './index';

// The always-thinking path reuses the MiniMax payload builder, which reads model cards.
vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

const provider = ModelProvider.MinimaxCodingPlan;
const defaultBaseURL = 'https://api.minimaxi.com/v1';

testProvider({
  Runtime: LobeMinimaxCodingPlanAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_MINIMAX_CODING_PLAN_CHAT_COMPLETION',
  chatModel: 'MiniMax-M2.7',
  test: {
    skipAPICall: true,
  },
});

describe('LobeMinimaxCodingPlanAI - always-thinking models', () => {
  it.each(['MiniMax-M4', 'MiniMax-M3.1-Flash'])(
    'sends the MiniMax API contract for %s',
    async (model) => {
      const runtime = new LobeMinimaxCodingPlanAI({ apiKey: 'test' });
      const createSpy = vi
        .spyOn(runtime['client'].chat.completions, 'create')
        .mockResolvedValue(new ReadableStream() as any);

      await runtime.chat({
        messages: [
          { content: 'reply', reasoning: { content: 'thought' }, role: 'assistant' },
          { content: 'next', role: 'user' },
        ],
        model,
        reasoning_effort: 'high',
        temperature: 1,
        thinking: { budget_tokens: 0, type: 'disabled' },
      } as any);

      const requestPayload = createSpy.mock.calls[0][0] as any;
      expect(requestPayload.messages[0].reasoning_content).toBe('thought');
      expect(requestPayload.reasoning_effort).toBe('high');
      expect(requestPayload.stream).toBe(true);
      expect(requestPayload).not.toHaveProperty('enable_thinking');
      expect(requestPayload.thinking).toBeUndefined();
      expect(requestPayload.temperature).toBeUndefined();
      expect(requestPayload).toHaveProperty('max_completion_tokens');
    },
  );
});
