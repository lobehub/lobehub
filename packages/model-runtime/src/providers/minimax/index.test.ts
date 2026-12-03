// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { ContextExceededPreFlightError } from '../../utils/resolveSafeMaxTokens';
import { LobeMinimaxCodingPlanAI } from '../minimaxCodingPlan';
import {
  anthropicParams,
  LobeMinimaxAI,
  LobeMinimaxAnthropicAI,
  LobeMinimaxOpenAI,
  openAIParams,
} from './index';

const loadModelsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue([
    {
      id: 'abab6.5s-chat',
      providerId: 'minimax',
    },
    {
      id: 'MiniMax-M3',
      maxOutput: 524_288,
      providerId: 'minimax',
    },
  ]),
);

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const provider = ModelProvider.Minimax;
const defaultOpenAIBaseURL = 'https://api.minimaxi.com/v1';
const anthropicBaseURL = 'https://api.minimax.io/anthropic';

testProvider({
  Runtime: LobeMinimaxOpenAI,
  provider,
  defaultBaseURL: defaultOpenAIBaseURL,
  chatDebugEnv: 'DEBUG_MINIMAX_CHAT_COMPLETION',
  chatModel: 'abab6.5s-chat',
  test: {
    skipAPICall: true,
  },
});

const handlePayload = openAIParams.chatCompletion!.handlePayload!;
const handleAnthropicPayload = anthropicParams.chatCompletion!.handlePayload!;

describe('LobeMinimaxAI', () => {
  const createRuntime = ({
    baseURL,
    sdkType,
  }: {
    baseURL?: string;
    sdkType?: string;
  } = {}) =>
    new LobeMinimaxAI({
      apiKey: 'test',
      ...(baseURL ? { baseURL } : {}),
      ...(sdkType ? { sdkType } : {}),
    });

  const resolveRouter = async (baseURL?: string, sdkType?: string) => {
    const runtime = createRuntime({ baseURL, sdkType });

    return (runtime as any).resolveMatchedRouter('MiniMax-M3');
  };

  const resolveFirstRouterOption = async (baseURL: string, sdkType: string) => {
    const runtime = createRuntime({ baseURL, sdkType });
    const router = await (runtime as any).resolveMatchedRouter('MiniMax-M3');
    const routerOptions = (runtime as any).normalizeRouterOptions(router);

    return {
      option: routerOptions[0],
      router,
    };
  };

  describe('RouterRuntime baseURL routing', () => {
    it('should route to OpenAI format by default', async () => {
      const router = await resolveRouter();

      expect(router.apiType).toBe('openai');
      expect(router.id).toBe('openai-compatible');
      expect(router.runtime).toBe(LobeMinimaxOpenAI);
    });

    it('should route to OpenAI format when baseURL ends with /v1', async () => {
      const router = await resolveRouter(defaultOpenAIBaseURL);

      expect(router.apiType).toBe('openai');
      expect(router.id).toBe('openai-compatible');
      expect(router.runtime).toBe(LobeMinimaxOpenAI);
    });

    it('should route to Anthropic format when baseURL ends with /anthropic', async () => {
      const router = await resolveRouter(anthropicBaseURL);

      expect(router.apiType).toBe('anthropic');
      expect(router.id).toBe('anthropic-compatible');
      expect(router.runtime).toBe(LobeMinimaxAnthropicAI);
    });

    it('should route to Anthropic format when sdkType is anthropic', async () => {
      const router = await resolveRouter(
        'https://api.minimax.io/anthropic/v1/messages',
        'anthropic',
      );

      expect(router.apiType).toBe('anthropic');
      expect(router.id).toBe('anthropic-compatible');
      expect(router.runtime).toBe(LobeMinimaxAnthropicAI);
    });

    it('should normalize /v1/messages before creating an Anthropic SDK runtime', async () => {
      const { option } = await resolveFirstRouterOption(
        'https://api.minimax.io/anthropic/v1/messages',
        'anthropic',
      );
      const runtime = new LobeMinimaxAnthropicAI({ apiKey: 'test', baseURL: option.baseURL });

      expect(option.baseURL).toBe(anthropicBaseURL);
      expect(runtime).toBeInstanceOf(LobeMinimaxAnthropicAI);
      expect((runtime as any).baseURL).toBe(anthropicBaseURL);
    });

    it('should let sdkType override legacy baseURL suffix routing', async () => {
      const router = await resolveRouter(anthropicBaseURL, 'openai');

      expect(router.apiType).toBe('openai');
      expect(router.id).toBe('openai-compatible');
      expect(router.runtime).toBe(LobeMinimaxOpenAI);
    });

    it('should reject unsupported sdkType values', async () => {
      await expect(resolveRouter(defaultOpenAIBaseURL, 'invalid')).rejects.toThrow(
        'Unsupported MiniMax sdkType: invalid',
      );
    });

    it.each([
      ['the default runtime', undefined, undefined, 'https://api.minimaxi.com/v1/models'],
      ['an Anthropic baseURL', anthropicBaseURL, undefined, 'https://api.minimaxi.com/v1/models'],
      [
        'an explicit Anthropic sdkType',
        'https://minimax-proxy.example.com/v1/messages',
        'anthropic',
        'https://minimax-proxy.example.com/v1/models',
      ],
    ])(
      'should use OpenAI-compatible model discovery for %s',
      async (_, baseURL, sdkType, expectedURL) => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({ data: [{ id: 'MiniMax-M3' }], object: 'list' }), {
            headers: { 'Content-Type': 'application/json' },
            status: 200,
          }),
        );

        try {
          await createRuntime({ baseURL, sdkType }).models();
          const [request] = fetchSpy.mock.calls[0]!;
          const requestURL = request instanceof Request ? request.url : String(request);

          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(requestURL).toBe(expectedURL);
        } finally {
          fetchSpy.mockRestore();
        }
      },
    );

    it('should pass modelIdMapping to the OpenAI-compatible runtime', async () => {
      const modelIdMapping = { 'minimax-public': 'MiniMax-M3' };
      const chatSpy = vi
        .spyOn(LobeMinimaxOpenAI.prototype as any, 'chat')
        .mockResolvedValue(new Response());

      try {
        const runtime = new LobeMinimaxAI({
          apiKey: 'test',
          modelIdMapping,
          sdkType: 'openai',
        });

        await runtime.chat({
          messages: [{ content: 'hi', role: 'user' }],
          model: 'minimax-public',
        });

        expect((chatSpy.mock.contexts[0] as any).modelIdMappingOptions.modelIdMapping).toEqual(
          modelIdMapping,
        );
      } finally {
        chatSpy.mockRestore();
      }
    });

    it('should pass modelIdMapping to the Anthropic-compatible runtime', async () => {
      const modelIdMapping = { 'minimax-public': 'MiniMax-M3' };
      const chatSpy = vi
        .spyOn(LobeMinimaxAnthropicAI.prototype as any, 'chat')
        .mockResolvedValue(new Response());

      try {
        const runtime = new LobeMinimaxAI({
          apiKey: 'test',
          modelIdMapping,
          sdkType: 'anthropic',
        });

        await runtime.chat({
          messages: [{ content: 'hi', role: 'user' }],
          model: 'minimax-public',
        });

        expect((chatSpy.mock.contexts[0] as any).modelIdMappingOptions.modelIdMapping).toEqual(
          modelIdMapping,
        );
      } finally {
        chatSpy.mockRestore();
      }
    });
  });
});

describe('LobeMinimaxAnthropicAI', () => {
  describe('init', () => {
    it('should correctly initialize with an API key', () => {
      const runtime = new LobeMinimaxAnthropicAI({ apiKey: 'test_api_key' });

      expect(runtime).toBeInstanceOf(LobeMinimaxAnthropicAI);
      expect((runtime as any).baseURL).toEqual(anthropicBaseURL);
    });
  });

  it('should derive Anthropic params from logical model while sending mapped model id', async () => {
    const runtime = new LobeMinimaxAnthropicAI({
      apiKey: 'test',
      modelIdMapping: { 'MiniMax-M3': 'upstream-minimax-m3' },
    });
    const createSpy = vi
      .spyOn((runtime as any).client.messages, 'create')
      .mockResolvedValue({ content: [] } as any);

    await runtime.chat({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M3',
      responseMode: 'json',
      stream: false,
    } as any);

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        max_tokens: 524_288,
        model: 'upstream-minimax-m3',
      }),
      expect.anything(),
    );
  });
});

describe('LobeMinimaxOpenAI', () => {
  it('should keep MiniMax-M3 payload handling on logical model while sending mapped model id', async () => {
    const runtime = new LobeMinimaxOpenAI({
      apiKey: 'test',
      modelIdMapping: { 'MiniMax-M3': 'upstream-minimax-m3' },
    });
    const createSpy = vi
      .spyOn(runtime['client'].chat.completions, 'create')
      .mockResolvedValue(new ReadableStream() as any);

    await runtime.chat({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M3',
      thinking: { type: 'disabled' },
    } as any);

    const requestPayload = createSpy.mock.calls[0][0] as any;
    expect(requestPayload.model).toBe('upstream-minimax-m3');
    expect(requestPayload).toHaveProperty('max_completion_tokens');
    expect(requestPayload).not.toHaveProperty('max_tokens');
    expect(requestPayload.thinking).toEqual({ type: 'disabled' });
  });
});

describe('MiniMax M4', () => {
  const model = 'MiniMax-M4';
  const levels = [undefined, 'low', 'medium', 'high', 'xhigh', 'max'] as const;

  it.each(levels)('delivers effort %s through all MiniMax routes', async (effort) => {
    const payload = {
      max_tokens: 300_000,
      messages: [{ content: 'Hello', role: 'user' as const }],
      model,
      reasoning_effort: effort,
      thinking: { budget_tokens: 2048, type: 'enabled' as const },
    };
    for (const Runtime of [LobeMinimaxOpenAI, LobeMinimaxCodingPlanAI]) {
      const runtime = new Runtime({ apiKey: 'test' });
      const create = vi
        .spyOn(runtime['client'].chat.completions, 'create')
        .mockResolvedValue(new ReadableStream() as any);
      await runtime.chat(payload);
      const request = create.mock.calls[0][0] as any;
      expect(request.model).toBe(model);
      expect(request.max_completion_tokens).toBe(262_144);
      expect(request.reasoning_effort).toBe(effort);
      expect(request.thinking).toBeUndefined();
      expect(request.enable_thinking).toBeUndefined();
    }

    const runtime = new LobeMinimaxAnthropicAI({ apiKey: 'test' });
    const create = vi
      .spyOn((runtime as any).client.messages, 'create')
      .mockResolvedValue({ content: [] });
    await runtime.chat({ ...payload, responseMode: 'json', stream: false });
    const request = create.mock.calls[0][0] as any;
    expect(request.max_tokens).toBe(262_144);
    expect(request.thinking).toEqual({ type: 'adaptive' });
    expect(request.output_config?.effort).toBe(effort);
  });

  it('retains reasoning in non-streaming M4 completions', async () => {
    const convert = openAIParams.chatCompletion!.handleTransformResponseToStream!;
    const stream = convert({
      choices: [{ message: { content: '43', reasoning_content: '17 plus 26', role: 'assistant' } }],
      model: 'MiniMax-M4',
    } as any);
    const { value } = await stream.getReader().read();
    expect(value).toMatchObject({ choices: [{ delta: { reasoning_content: '17 plus 26' } }] });
  });

  it('replays reasoning with tool calls and retains native image and video content', async () => {
    const content = [
      { image_url: { url: 'data:image/png;base64,AQ==' }, type: 'image_url' },
      { type: 'video_url', video_url: { url: 'mm_file://clip' } },
    ];
    const tool_calls = [
      { function: { arguments: '{}', name: 'inspect' }, id: 'call_1', type: 'function' },
    ];
    const payload = {
      max_tokens: 4096,
      model,
      messages: [
        { content, role: 'user' },
        {
          content: '',
          reasoning: { content: 'Inspect this clip.' },
          role: 'assistant',
          tool_calls,
        },
        { content: 'done', role: 'tool', tool_call_id: 'call_1' },
      ],
    } as any;
    const chat = handlePayload(payload);
    expect(chat.max_completion_tokens).toBe(4096);
    expect(chat.messages[0].content).toEqual(content);
    expect(chat.messages[1]).toMatchObject({ reasoning_content: 'Inspect this clip.', tool_calls });
    const messages = await handleAnthropicPayload(payload, {} as any);
    expect(messages.messages[0].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'image' }),
        expect.objectContaining({ type: 'video' }),
      ]),
    );
    expect(messages.messages[1].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ thinking: 'Inspect this clip.', type: 'thinking' }),
        expect.objectContaining({ id: 'call_1', type: 'tool_use' }),
      ]),
    );
  });
});

describe('LobeMinimaxAI - handlePayload', () => {
  it('respects an explicitly provided max_tokens', () => {
    const result = handlePayload({
      max_tokens: 4096,
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M2.7',
      temperature: 1,
    } as any);

    expect(result.max_tokens).toBe(4096);
  });

  it('derives max_tokens from the model maxOutput when input is small', () => {
    const result = handlePayload({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M2.7',
      temperature: 1,
    } as any);

    // MiniMax-M2.7 maxOutput is 131_072 and contextWindowTokens is 204_800.
    // With a tiny input, max_tokens should equal maxOutput.
    expect(result.max_tokens).toBe(131_072);
  });

  it('caps max_tokens when input + tools fill most of the context window', () => {
    // Mimic the scenario: many large tool definitions.
    // MiniMax-M2.7: contextWindow=204_800, maxOutput=131_072. Need >72k tokens
    // of input to push the dynamic cap below maxOutput.
    const heavyTool = {
      function: {
        description: 'x'.repeat(500_000),
        name: 'big_tool',
        parameters: { properties: {}, type: 'object' },
      },
      type: 'function',
    };

    const result = handlePayload({
      messages: [{ content: 'hello', role: 'user' }],
      model: 'MiniMax-M2.7',
      temperature: 1,
      tools: [heavyTool],
    } as any);

    expect(result.max_tokens).toBeDefined();
    expect(result.max_tokens).toBeLessThan(131_072);
    expect(result.max_tokens).toBeGreaterThanOrEqual(1024);
  });

  it('throws ContextExceededPreFlightError when no headroom remains', () => {
    // M2-her: contextWindow=65_536. With ~67k tokens of input there is no
    // room left for the minimum 1024 output tokens, so we should bail out
    // before the request reaches the upstream API.
    const longContent = 'a'.repeat(450_000);

    expect(() =>
      handlePayload({
        messages: [{ content: longContent, role: 'user' }],
        model: 'M2-her',
        temperature: 1,
      } as any),
    ).toThrow(ContextExceededPreFlightError);
  });

  it('estimates tokens against the sanitized messages, not the raw payload', () => {
    // Signed reasoning is stripped before sending, so a long signed
    // reasoning trace must NOT count toward the input estimate.
    // M2-her has contextWindow=65_536; ~60k tokens of signed reasoning
    // would otherwise exceed the window and throw.
    const longSignedReasoning = 'r'.repeat(400_000);

    expect(() =>
      handlePayload({
        messages: [
          {
            content: 'short reply',
            reasoning: { content: longSignedReasoning, signature: 'sig-1' },
            role: 'assistant',
          },
          { content: 'next', role: 'user' },
        ],
        model: 'M2-her',
        temperature: 1,
      } as any),
    ).not.toThrow();
  });

  it('preserves existing message and parameter handling', () => {
    const result = handlePayload({
      messages: [
        {
          content: 'reply',
          reasoning: { content: 'thought', signature: undefined },
          role: 'assistant',
        },
        { content: 'next', role: 'user' },
      ],
      model: 'MiniMax-M2.7',
      temperature: 0,
      top_p: 0.9,
    } as any);

    // Reasoning content without a signature should become reasoning_details.
    expect(result.messages[0].reasoning_details).toEqual([
      {
        format: 'MiniMax-response-v1',
        id: 'reasoning-text-0',
        index: 0,
        text: 'thought',
        type: 'reasoning.text',
      },
    ]);
    // Temperature <= 0 is dropped because MiniMax rejects it.
    expect(result.temperature).toBeUndefined();
    // Non-M3 MiniMax models keep the existing friendly reasoning format.
    expect(result.reasoning_split).toBe(true);
  });

  it('enables Interleaved Thinking friendly format for MiniMax-M3', () => {
    const result = handlePayload({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M3',
      max_tokens: 4096,
      n: 2,
      temperature: 0,
      thinking: { budget_tokens: 1024, type: 'enabled' },
      top_p: 1.5,
    } as any);

    expect(result.max_completion_tokens).toBe(4096);
    expect(result.max_tokens).toBeUndefined();
    expect(result.reasoning_split).toBe(true);
    expect(result.preserveThinking).toBeUndefined();
    expect(result.temperature).toBeUndefined();
    expect(result.thinking).toEqual({ type: 'adaptive' });
    expect(result.top_p).toBe(1);
  });

  it('maps disabled enableReasoning payload to MiniMax-M3 thinking disabled', () => {
    const result = handlePayload({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M3',
      thinking: { budget_tokens: 0, type: 'disabled' },
    } as any);

    expect(result.thinking).toEqual({ type: 'disabled' });
  });

  it('sends reasoning_effort and never disabled thinking or temperature for MiniMax-M3.1-Flash', () => {
    const result = handlePayload({
      max_tokens: 4096,
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M3.1-Flash',
      reasoning_effort: 'max',
      temperature: 1,
      thinking: { budget_tokens: 0, type: 'disabled' },
    } as any);

    expect(result.max_completion_tokens).toBe(4096);
    expect(result.reasoning_effort).toBe('max');
    expect(result.temperature).toBeUndefined();
    expect(result.thinking).toBeUndefined();
  });

  it('passes through MiniMax-M3 multimodal user content', () => {
    const content = [
      { text: 'describe this media', type: 'text' },
      { image_url: { url: 'https://example.com/image.png' }, type: 'image_url' },
      { type: 'video_url', video_url: { url: 'https://example.com/video.mp4' } },
    ];

    const result = handlePayload({
      messages: [{ content, role: 'user' }],
      model: 'MiniMax-M3',
    } as any);

    expect(result.messages[0].content).toBe(content);
  });

  it('omits rejected image detail "auto" to use MiniMax default behavior', () => {
    const imagePart = {
      image_url: { detail: 'auto', url: 'https://example.com/image.png' },
      type: 'image_url',
    };
    const content = [{ text: 'describe this image', type: 'text' }, imagePart];

    const result = handlePayload({
      messages: [{ content, role: 'user' }],
      model: 'MiniMax-M3',
    } as any);

    expect((result.messages[0].content as any)[1].image_url).toEqual({
      url: 'https://example.com/image.png',
    });
    // Original payload must not be mutated in place.
    expect(imagePart.image_url.detail).toBe('auto');
  });

  it('leaves supported image detail values untouched', () => {
    const content = [
      { image_url: { detail: 'low', url: 'https://example.com/image.png' }, type: 'image_url' },
      {
        image_url: { detail: 'default', url: 'https://example.com/image.png' },
        type: 'image_url',
      },
      { image_url: { detail: 'high', url: 'https://example.com/image.png' }, type: 'image_url' },
      { image_url: { url: 'https://example.com/image.png' }, type: 'image_url' },
    ];

    const result = handlePayload({
      messages: [{ content, role: 'user' }],
      model: 'MiniMax-M3',
    } as any);

    expect(result.messages[0].content).toBe(content);
  });

  it('keeps reasoning_split enabled for non-M3 MiniMax models', () => {
    const result = handlePayload({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'MiniMax-M2.7',
      preserveThinking: false,
    } as any);

    expect(result.reasoning_split).toBe(true);
  });
});

describe('LobeMinimaxAnthropicAI - handlePayload', () => {
  it('normalizes MiniMax sampling params consistently with the OpenAI runtime', async () => {
    const result = await handleAnthropicPayload(
      {
        max_tokens: 4096,
        messages: [{ content: 'hi', role: 'user' }],
        model: 'MiniMax-M3',
        temperature: 1.6,
        top_p: 0.9,
      } as any,
      {} as any,
    );

    expect(result.temperature).toBeUndefined();
    expect(result.top_p).toBe(0.9);
  });

  it('maps reasoning_effort to output_config.effort for MiniMax-M3.1-Flash', async () => {
    const result = await handleAnthropicPayload(
      {
        max_tokens: 4096,
        messages: [{ content: 'hi', role: 'user' }],
        model: 'MiniMax-M3.1-Flash',
        reasoning_effort: 'xhigh',
        temperature: 1,
      } as any,
      {} as any,
    );

    expect((result as any).output_config).toEqual({ effort: 'xhigh' });
    expect(result.temperature).toBeUndefined();
    expect(result.thinking).toBeUndefined();
  });

  it('converts assistant reasoning history to Anthropic thinking blocks', async () => {
    const result = await handleAnthropicPayload(
      {
        max_tokens: 4096,
        messages: [
          {
            content: 'answer',
            reasoning: { content: 'thinking history' },
            role: 'assistant',
          },
          { content: 'next', role: 'user' },
        ],
        model: 'MiniMax-M3',
      } as any,
      {} as any,
    );

    expect(result.messages[0]).toEqual({
      content: [
        { thinking: 'thinking history', type: 'thinking' },
        { text: 'answer', type: 'text' },
      ],
      role: 'assistant',
    });
  });

  // Regression: context-engine history may carry Claude-signed (or
  // signature-only) thinking parts inside array content. Foreign signatures
  // must be stripped, parts without thinking text dropped, and no duplicate
  // block prepended from `reasoning`.
  it('sanitizes context-engine thinking parts in assistant array content', async () => {
    const result = await handleAnthropicPayload(
      {
        max_tokens: 4096,
        messages: [
          {
            content: [
              { signature: 'claude-signature', type: 'thinking' },
              { text: 'first answer', type: 'text' },
            ],
            reasoning: { signature: 'claude-signature' },
            role: 'assistant',
          },
          { content: 'next', role: 'user' },
          {
            content: [
              { signature: 'claude-signature-2', thinking: 'claude thoughts', type: 'thinking' },
              { text: 'second answer', type: 'text' },
            ],
            reasoning: { content: 'claude thoughts', signature: 'claude-signature-2' },
            role: 'assistant',
          },
          { content: 'continue', role: 'user' },
        ],
        model: 'MiniMax-M3',
      } as any,
      {} as any,
    );

    expect(result.messages[0]).toEqual({
      content: [{ text: 'first answer', type: 'text' }],
      role: 'assistant',
    });
    expect(result.messages[2]).toEqual({
      content: [
        { thinking: 'claude thoughts', type: 'thinking' },
        { text: 'second answer', type: 'text' },
      ],
      role: 'assistant',
    });
    expect(JSON.stringify(result.messages)).not.toContain('claude-signature');
  });
});
