// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeGoogleAI } from './index';

const createEmptyStream = () =>
  (async function* () {
    yield { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' } }] };
  })();

describe('LobeGoogleAI Gemini Helium compatibility', () => {
  let instance: LobeGoogleAI;

  beforeEach(() => {
    instance = new LobeGoogleAI({ apiKey: 'test-key' });
    vi.spyOn(instance['client'].models, 'generateContentStream').mockResolvedValue(
      createEmptyStream() as any,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('omits deprecated sampling params and thinkingBudget, strips assistant prefill, and forwards reasoning_effort as thinkingLevel', async () => {
    await instance.chat({
      messages: [
        { content: 'Hello', role: 'user' },
        { content: 'Prefill', role: 'assistant' },
      ],
      model: 'gemini-helium',
      reasoning_effort: 'xhigh',
      temperature: 0.7,
      thinkingBudget: 2048,
      top_p: 0.9,
    });

    const [request] = (instance['client'].models.generateContentStream as any).mock.calls[0];

    expect(request.config.temperature).toBeUndefined();
    expect(request.config.topP).toBeUndefined();
    expect(request.config.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingBudget: undefined,
      thinkingLevel: 'xhigh',
    });
    expect(request.contents).toHaveLength(1);
    expect(request.contents[0]).toMatchObject({
      parts: [{ text: 'Hello' }],
      role: 'user',
    });
  });

  it('combines search, urlContext and function tools with includeServerSideToolInvocations', async () => {
    await instance.chat({
      enabledSearch: true,
      messages: [{ content: 'Search and call tool', role: 'user' }],
      model: 'gemini-helium',
      reasoning_effort: 'minimal',
      tools: [
        {
          function: { description: 'A test tool', name: 'test_tool' },
          type: 'function',
        },
      ],
      urlContext: true,
    });

    const [request] = (instance['client'].models.generateContentStream as any).mock.calls[0];

    expect(request.config.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingBudget: undefined,
      thinkingLevel: 'minimal',
    });
    expect(request.config.tools).toEqual([
      { urlContext: {} },
      { googleSearch: {} },
      {
        functionDeclarations: [
          {
            description: 'A test tool',
            name: 'test_tool',
            parametersJsonSchema: {
              properties: { dummy: { type: 'string' } },
              type: 'object',
            },
          },
        ],
      },
    ]);
    expect(request.config.toolConfig).toEqual({ includeServerSideToolInvocations: true });
  });
});
