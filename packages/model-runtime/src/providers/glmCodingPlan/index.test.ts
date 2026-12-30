// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeGLMCodingPlanAI } from './index';

const provider = ModelProvider.GLMCodingPlan;
const defaultBaseURL = 'https://open.bigmodel.cn/api/coding/paas/v4';

testProvider({
  Runtime: LobeGLMCodingPlanAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_GLM_CODING_PLAN_CHAT_COMPLETION',
  chatModel: 'GLM-4.7',
  test: {
    skipAPICall: true,
  },
});

describe('LobeGLMCodingPlanAI - GLM-5.4 reasoning', () => {
  it('forwards model and reasoning_effort for glm-5.4', async () => {
    const runtime = new LobeGLMCodingPlanAI({ apiKey: 'test' });
    const createSpy = vi
      .spyOn(runtime['client'].chat.completions, 'create')
      .mockResolvedValue(new ReadableStream() as any);

    await runtime.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'glm-5.4',
      reasoning_effort: 'low',
      thinking: { type: 'enabled' },
    });

    const requestPayload = createSpy.mock.calls[0][0] as any;
    expect(requestPayload.model).toBe('glm-5.4');
    expect(requestPayload.reasoning_effort).toBe('low');
  });
});
