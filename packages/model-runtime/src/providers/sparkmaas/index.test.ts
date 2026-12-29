// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import type { ChatStreamPayload } from '../../types';
import { applyModelExtendParams } from '../../utils/modelExtendParams';
import { LobeSparkMaaSAI, params } from './index';

testProvider({
  Runtime: LobeSparkMaaSAI,
  chatDebugEnv: 'DEBUG_SPARKMAAS_CHAT_COMPLETION',
  chatModel: 'spark-x2.6-4b',
  defaultBaseURL: params.baseURL,
  provider: ModelProvider.SparkMaaS,
  // The generic harness expects adjustable sampling; assert the actual HTTP body below.
  test: { skipAPICall: true, skipDebug: true },
});

const messages: ChatStreamPayload['messages'] = [{ content: '你好 "Spark"\n🌟', role: 'user' }];
const usage = { completion_tokens: 3, prompt_tokens: 8, total_tokens: 11 };
const completion = {
  choices: [
    {
      finish_reason: 'stop',
      index: 0,
      message: { content: '回答🌟', reasoning_content: '思考', role: 'assistant' },
    },
  ],
  created: 1,
  id: 'completion-test',
  model: 'spark-x2.6-4b',
  object: 'chat.completion',
  usage,
};

const sse = (chunks: unknown[]) =>
  new Response(
    [...chunks.map((chunk) => JSON.stringify(chunk)), '[DONE]']
      .map((data) => `data: ${data}\n\n`)
      .join(''),
    {
      headers: { 'Content-Type': 'text/event-stream' },
    },
  );

const chunk = (delta: object, finish_reason: string | null = null, extra = {}) => ({
  choices: [{ delta, finish_reason, index: 0 }],
  created: 1,
  id: 'stream-test',
  model: 'spark-x2.6-4b',
  object: 'chat.completion.chunk',
  ...extra,
});

function setup(response: () => Response, baseURL?: string) {
  const requests: { body: any; headers: Headers; url: string }[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    requests.push({ body: await request.json(), headers: request.headers, url: request.url });
    return response();
  });
  const runtime = new LobeSparkMaaSAI({
    apiKey: 'synthetic-sparkmaas-key',
    ...(baseURL && { baseURL }),
    fetch: fetchMock,
    maxRetries: 0,
  });
  return { requests, runtime };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('SparkMaaS HTTP integration', () => {
  it('does not log conversation bodies through a provider debug switch', async () => {
    vi.stubEnv('DEBUG_SPARKMAAS_CHAT_COMPLETION', '1');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { runtime } = setup(() => Response.json(completion));
    await (
      await runtime.chat({
        messages: [{ content: 'private-test-message', role: 'user' }],
        model: 'spark-x2.6-4b',
        stream: false,
      })
    ).text();
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-test-message');
  });

  it.each(['spark-x2.6', 'spark-x2.6-4b'])(
    'routes %s and preserves non-streaming reasoning',
    async (model) => {
      const { requests, runtime } = setup(() => Response.json(completion));
      const response = await runtime.chat({
        messages,
        model,
        stream: false,
        temperature: 0,
        top_p: 0.2,
      });
      const output = await response.text();
      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe(`${params.baseURL}/chat/completions`);
      expect(requests[0].headers.get('authorization')).toBe('Bearer synthetic-sparkmaas-key');
      expect(requests[0].body).toMatchObject({
        messages,
        model,
        stream: false,
        temperature: 1,
        top_p: 0.95,
      });
      expect(requests[0].body).not.toHaveProperty('thinking');
      expect(output).toContain('思考');
      expect(output).toContain('回答🌟');
      expect(output).toContain('event: usage');
    },
  );

  it.each(['enabled', 'disabled', 'auto'] as const)(
    'sends the UI thinking selection %s',
    async (type) => {
      const { requests, runtime } = setup(
        () => Response.json(completion),
        'https://relay.example/v2',
      );
      const model = 'spark-x2.6';
      const extended = applyModelExtendParams({
        chatConfig: { thinking: type },
        extendParams: ['thinking'],
        model,
      });
      expect(extended).toEqual({ thinking: { type } });
      await runtime.chat({
        apiMode: 'responses',
        messages,
        model,
        stream: false,
        // Spark also accepts the UI's 'auto' mode, which the shared payload type omits.
        thinking: extended.thinking as ChatStreamPayload['thinking'],
      });
      expect(requests[0].url).toBe('https://relay.example/v2/chat/completions');
      expect(requests[0].body.thinking).toEqual({ type });
      expect(requests[0].body).not.toHaveProperty('apiMode');
      expect(requests[0].body).not.toHaveProperty('reasoning_effort');
    },
  );

  it('does not send unsupported top_k or an empty reasoning object', () => {
    const result = params.chatCompletion.handlePayload({
      messages,
      model: 'spark-x2.6',
      thinking: null,
      top_k: 5,
    } as unknown as ChatStreamPayload);
    expect(result).not.toHaveProperty('top_k');
    expect(result).not.toHaveProperty('thinking');
    expect(result.stream).toBe(true);
  });

  it('preserves mixed reasoning/text and final content with usage', async () => {
    const { runtime } = setup(() =>
      sse([
        chunk({ content: '回答', reasoning_content: '思考' }),
        chunk({}),
        chunk({ content: '🌟' }, 'stop', { usage }),
      ]),
    );
    const output = await (await runtime.chat({ messages, model: 'spark-x2.6-4b' })).text();
    expect(output).toContain('思考');
    expect(output).toContain('回答');
    expect(output).toContain('🌟');
    expect(output).toContain('event: usage');
    expect(output.indexOf('思考')).toBeLessThan(output.indexOf('回答'));
  });

  it('preserves fragmented tool arguments and the next-turn tool result', async () => {
    const tool = {
      function: {
        name: 'echo',
        parameters: { properties: { text: { type: 'string' } }, type: 'object' },
      },
      type: 'function' as const,
    };
    const { requests, runtime } = setup(() =>
      sse([
        chunk({
          tool_calls: [
            {
              function: { arguments: '{"text":', name: 'echo' },
              id: 'call_1',
              index: 0,
              type: 'function',
            },
          ],
        }),
        chunk({ tool_calls: [{ function: { arguments: '"你好🌟"}' }, index: 0 }] }),
        chunk({}, 'tool_calls', { usage }),
      ]),
    );
    const output = await (
      await runtime.chat({ messages, model: 'spark-x2.6-4b', tools: [tool] })
    ).text();
    expect(output).toContain('call_1');
    expect(output).toContain('你好🌟');
    expect(requests[0].body.tools).toEqual([tool]);
    const nextMessages: ChatStreamPayload['messages'] = [
      ...messages,
      {
        content: '',
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{"text":"你好🌟"}', name: 'echo' },
            id: 'call_1',
            type: 'function',
          },
        ],
      },
      { content: '工具结果\n"原样"', role: 'tool', tool_call_id: 'call_1' },
    ];
    await runtime.chat({ messages: nextMessages, model: 'spark-x2.6-4b', tools: [tool] });
    expect(requests[1].body.messages.at(-1)).toMatchObject(nextMessages.at(-1)!);
    expect(requests[1].body.messages.at(-2).tool_calls[0]).toMatchObject({
      id: 'call_1',
      function: { arguments: '{"text":"你好🌟"}', name: 'echo' },
    });
  });

  it.each([401, 429, 500])('propagates HTTP %s failures instead of succeeding', async (status) => {
    const { requests, runtime } = setup(() =>
      Response.json(
        { error: { message: 'synthetic upstream failure', type: 'api_error' } },
        { status },
      ),
    );
    await expect(runtime.chat({ messages, model: 'spark-x2.6-4b' })).rejects.toMatchObject({
      provider: 'sparkmaas',
    });
    expect(requests).toHaveLength(1);
  });

  it('keeps structured generation on Chat with tool calling and fixed sampling', async () => {
    const tool = {
      function: {
        name: 'echo',
        parameters: { type: 'object', properties: { text: { type: 'string' } } },
      },
      type: 'function' as const,
    };
    const result = {
      ...completion,
      choices: [
        {
          finish_reason: 'tool_calls',
          index: 0,
          message: {
            content: null,
            role: 'assistant',
            tool_calls: [
              {
                function: { name: 'echo', arguments: '{"text":"ok"}' },
                id: 'call_1',
                type: 'function',
              },
            ],
          },
        },
      ],
    };
    const { requests, runtime } = setup(() => Response.json(result));
    await expect(
      runtime.generateObject({
        messages: [{ content: 'echo', role: 'user' }],
        model: 'spark-x2.6-4b',
        responseApi: true,
        thinking: { type: 'disabled' },
        tools: [tool],
      }),
    ).resolves.toEqual([{ arguments: { text: 'ok' }, name: 'echo' }]);
    expect(requests[0].url).toBe(`${params.baseURL}/chat/completions`);
    expect(requests[0].body).toMatchObject({
      temperature: 1,
      thinking: { type: 'disabled' },
      top_p: 0.95,
      tools: [tool],
    });
    expect(requests[0].body).not.toHaveProperty('response_format');
    await expect(
      runtime.generateObject({
        messages: [{ content: 'echo', role: 'user' }],
        model: 'spark-x2.6-4b',
        responseApi: true,
        schema: {
          name: 'echo',
          schema: { properties: { text: { type: 'string' } }, required: ['text'], type: 'object' },
        },
      }),
    ).resolves.toEqual({ text: 'ok' });
    expect(requests[1].url).toBe(`${params.baseURL}/chat/completions`);
    expect(requests[1].body).not.toHaveProperty('response_format');
    expect(requests[1].body.tool_choice).toEqual({ function: { name: 'echo' }, type: 'function' });
  });
});
