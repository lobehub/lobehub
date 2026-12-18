// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import OpenAI from 'openai';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOpenAICompatibleRuntime, isResponseFormatUnsupportedError } from './index';

// Pricing lookup reaches into model-bank's async provider loading, which is
// irrelevant to these tests (and unavailable in some monorepo test setups).
vi.mock('../../utils/getModelPricing', () => ({
  getModelPricing: vi.fn().mockResolvedValue(undefined),
}));

const TestRuntime = createOpenAICompatibleRuntime({
  baseURL: 'https://api.test.com/v1',
  provider: 'testprovider',
});

const generateObjectPayload = {
  messages: [{ content: 'Generate a handoff', role: 'user' as const }],
  model: 'gpt-anything',
  schema: {
    name: 'task_topic_handoff',
    schema: {
      additionalProperties: false,
      properties: { summary: { type: 'string' }, title: { type: 'string' } },
      required: ['title', 'summary'],
      type: 'object' as const,
    },
  },
};

const toolCallResponse = {
  choices: [
    {
      message: {
        tool_calls: [
          {
            function: {
              arguments: '{"summary":"Task completed","title":"Done"}',
              name: 'task_topic_handoff',
            },
            id: 'call_1',
            type: 'function',
          },
        ],
      },
    },
  ],
};

const responseFormatUnsupportedError = Object.assign(
  new Error('400 Error from provider (DeepSeek): This response_format type is unavailable now'),
  { status: 400 },
);

const providerContentFilterError = new OpenAI.BadRequestError(
  400,
  {
    code: 'content_filter',
    message: 'The provider blocked this prompt.',
    type: 'content_filter',
  },
  'content filter',
  new Headers(),
);

describe('isResponseFormatUnsupportedError', () => {
  it('should match DeepSeek json_schema rejection variants', () => {
    expect(
      isResponseFormatUnsupportedError(new Error('This response_format type is unavailable now')),
    ).toBe(true);
    expect(
      isResponseFormatUnsupportedError({
        error: {
          message:
            'Failed to deserialize the JSON body into the target type: response_format: response_format.type `json_schema` is unavailable now at line 1 column 1193',
        },
      }),
    ).toBe(true);
  });

  it('should not match unrelated errors', () => {
    expect(isResponseFormatUnsupportedError(new Error('Insufficient Balance'))).toBe(false);
    expect(isResponseFormatUnsupportedError(undefined)).toBe(false);
    expect(isResponseFormatUnsupportedError('response_format')).toBe(false);
  });
});

describe('generateObject tool-calling fallback', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const createInstance = () => new TestRuntime({ apiKey: 'test' });

  const getCreateMock = (instance: any) => instance.client.chat.completions.create as Mock;

  it('should proactively use tool calling for DeepSeek-family models', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockResolvedValue(
      toolCallResponse as any,
    );

    const result = await instance.generateObject({
      ...generateObjectPayload,
      model: 'deepseek-v4-flash',
    });

    const createMock = getCreateMock(instance);
    expect(createMock).toHaveBeenCalledTimes(1);

    const requestPayload = createMock.mock.calls[0][0];
    expect(requestPayload.response_format).toBeUndefined();
    expect(requestPayload.tool_choice).toEqual({
      function: { name: 'task_topic_handoff' },
      type: 'function',
    });
    expect(result).toEqual({ summary: 'Task completed', title: 'Done' });
  });

  it('should retry via tool calling when the provider rejects json_schema', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create')
      .mockRejectedValueOnce(responseFormatUnsupportedError)
      .mockResolvedValueOnce(toolCallResponse as any);

    // model id gives no hint that the upstream is DeepSeek (e.g. gateway alias)
    const result = await instance.generateObject({ ...generateObjectPayload, model: 'big-pickle' });

    const createMock = getCreateMock(instance);
    expect(createMock).toHaveBeenCalledTimes(2);

    const firstPayload = createMock.mock.calls[0][0];
    expect(firstPayload.response_format).toEqual(expect.objectContaining({ type: 'json_schema' }));

    const retryPayload = createMock.mock.calls[1][0];
    expect(retryPayload.response_format).toBeUndefined();
    expect(retryPayload.tool_choice).toEqual({
      function: { name: 'task_topic_handoff' },
      type: 'function',
    });
    expect(result).toEqual({ summary: 'Task completed', title: 'Done' });
  });

  it('should not retry on unrelated provider errors', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockRejectedValue(
      Object.assign(new Error('Insufficient Balance'), { status: 402 }),
    );

    await expect(
      instance.generateObject({ ...generateObjectPayload, model: 'big-pickle' }),
    ).rejects.toMatchObject({ message: expect.stringContaining('Insufficient Balance') });

    expect(getCreateMock(instance)).toHaveBeenCalledTimes(1);
  });

  it('should classify content_filter error codes as provider content policy violations', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockRejectedValue(
      providerContentFilterError,
    );

    await expect(
      instance.generateObject({
        ...generateObjectPayload,
        model: 'gpt-4o',
        responseApi: false,
      }),
    ).rejects.toMatchObject({
      error: {
        code: 'content_filter',
        type: 'content_filter',
      },
      errorType: AgentRuntimeErrorType.ProviderContentPolicyViolation,
    });

    expect(getCreateMock(instance)).toHaveBeenCalledTimes(1);
  });

  it('should classify nested content_filter payloads as provider content policy violations', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockRejectedValue(
      new OpenAI.APIError(
        400,
        {
          error: {
            code: 'content_filter',
            message: 'The provider blocked this prompt.',
            type: 'content_filter',
          },
          status: 400,
        },
        'content filter',
        new Headers(),
      ),
    );

    await expect(
      instance.generateObject({
        ...generateObjectPayload,
        model: 'gpt-4o',
        responseApi: false,
      }),
    ).rejects.toMatchObject({
      error: {
        error: expect.objectContaining({
          code: 'content_filter',
          type: 'content_filter',
        }),
      },
      errorType: AgentRuntimeErrorType.ProviderContentPolicyViolation,
    });

    expect(getCreateMock(instance)).toHaveBeenCalledTimes(1);
  });

  it('should classify content policy finish reasons as provider content policy violations', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockRejectedValue(
      new OpenAI.APIError(
        400,
        {
          choices: [{ finish_reason: 'content_policy_violation' }],
          message: 'The provider blocked this prompt.',
          status: 400,
        },
        'content filter',
        new Headers(),
      ),
    );

    await expect(
      instance.generateObject({
        ...generateObjectPayload,
        model: 'gpt-4o',
        responseApi: false,
      }),
    ).rejects.toMatchObject({
      error: {
        choices: [expect.objectContaining({ finish_reason: 'content_policy_violation' })],
      },
      errorType: AgentRuntimeErrorType.ProviderContentPolicyViolation,
    });

    expect(getCreateMock(instance)).toHaveBeenCalledTimes(1);
  });
});

describe('generateObject via Responses API', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const createInstance = () => new TestRuntime({ apiKey: 'test' });

  const multimodalPayload = {
    ...generateObjectPayload,
    messages: [
      { content: 'You distil standards.', role: 'system' as const },
      {
        content: [
          { text: 'What is wrong in this frame?', type: 'text' as const },
          {
            image_url: { detail: 'high' as const, url: 'data:image/png;base64,AAAA' },
            type: 'image_url' as const,
          },
        ],
        role: 'user' as const,
      },
    ],
    responseApi: true,
  };

  it('should convert content parts to Responses input parts', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.responses, 'create')
      .mockResolvedValue({ output_text: '{"summary":"s","title":"t"}' } as any);

    const result = await instance.generateObject(multimodalPayload as any);

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.input).toEqual([
      { content: 'You distil standards.', role: 'developer' },
      {
        content: [
          { text: 'What is wrong in this frame?', type: 'input_text' },
          { detail: 'high', image_url: 'data:image/png;base64,AAAA', type: 'input_image' },
        ],
        role: 'user',
      },
    ]);
    expect(result).toEqual({ summary: 's', title: 't' });
  });

  it('should leave string content untouched', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.responses, 'create')
      .mockResolvedValue({ output_text: '{"summary":"s","title":"t"}' } as any);

    await instance.generateObject({ ...generateObjectPayload, responseApi: true } as any);

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.input).toEqual([{ content: 'Generate a handoff', role: 'user' }]);
  });
});

async function* createMockStream<T>(chunks: T[]): AsyncGenerator<T> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

describe('generateObject streaming collection (Chat Completions)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const createInstance = () => new TestRuntime({ apiKey: 'test' });

  it('should stream json_schema requests, ignore reasoning deltas, and report usage', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValue(
        createMockStream([
          {
            choices: [{ delta: { reasoning_content: 'thinking...', role: 'assistant' }, index: 0 }],
          },
          {
            choices: [{ delta: { content: '{"title":"Done",' }, index: 0 }],
          },
          {
            choices: [{ delta: { content: '"summary":"Streamed"}' }, index: 0 }],
          },
          {
            choices: [],
            usage: { completion_tokens: 12, prompt_tokens: 34, total_tokens: 46 },
          },
        ]) as any,
      );

    const onUsage = vi.fn();
    const result = await instance.generateObject(
      { ...generateObjectPayload, model: 'gpt-4o', responseApi: false },
      { onUsage },
    );

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.stream).toBe(true);
    expect(requestPayload.stream_options).toEqual({ include_usage: true });
    expect(result).toEqual({ summary: 'Streamed', title: 'Done' });
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        totalInputTokens: 34,
        totalOutputTokens: 12,
        totalTokens: 46,
      }),
    );
  });

  it('should assemble chunked tool_calls in forced tool-calling mode', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValue(
        createMockStream([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      function: { arguments: '{"title":', name: 'task_topic_handoff' },
                      id: 'call_stream_1',
                      index: 0,
                      type: 'function',
                    },
                  ],
                },
                index: 0,
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      function: { arguments: '"Done","summary":"Via stream"}' },
                      index: 0,
                    },
                  ],
                },
                index: 0,
              },
            ],
          },
          {
            choices: [],
            usage: { completion_tokens: 10, prompt_tokens: 20, total_tokens: 30 },
          },
        ]) as any,
      );

    const onUsage = vi.fn();
    const result = await instance.generateObject(
      { ...generateObjectPayload, model: 'deepseek-v4-flash' },
      { onUsage },
    );

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.stream).toBe(true);
    expect(requestPayload.stream_options).toEqual({ include_usage: true });
    expect(result).toEqual({ summary: 'Via stream', title: 'Done' });
    expect(onUsage).toHaveBeenCalledTimes(1);
  });

  it('should assemble interleaved parallel tool_calls ordered by index', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockResolvedValue(
      createMockStream([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { id: 'call_b', index: 1, type: 'function' },
                  {
                    function: { arguments: '{"city":', name: 'get_weather' },
                    id: 'call_a',
                    index: 0,
                    type: 'function',
                  },
                ],
              },
              index: 0,
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { function: { arguments: '{"tz":"UTC"}', name: 'get_time' }, index: 1 },
                  { function: { arguments: '"Tokyo"}' }, index: 0 },
                ],
              },
              index: 0,
            },
          ],
        },
      ]) as any,
    );

    const result = await instance.generateObject({
      messages: [{ content: 'Weather and time', role: 'user' as const }],
      model: 'gpt-4o',
      responseApi: false,
      tools: [
        {
          function: {
            name: 'get_weather',
            parameters: { properties: { city: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
        {
          function: {
            name: 'get_time',
            parameters: { properties: { tz: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
      ],
    });

    expect(result).toEqual([
      { arguments: { city: 'Tokyo' }, name: 'get_weather' },
      { arguments: { tz: 'UTC' }, name: 'get_time' },
    ]);
  });

  it('should stay non-streaming to preserve usage reporting when excludeUsage is configured', async () => {
    const NoUsageRuntime = createOpenAICompatibleRuntime({
      baseURL: 'https://api.test.com/v1',
      chatCompletion: { excludeUsage: true },
      provider: 'testprovider',
    });
    const instance = new NoUsageRuntime({ apiKey: 'test' });
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValue({
        choices: [{ message: { content: '{"title":"Ok","summary":"Preserved usage"}' } }],
        usage: { completion_tokens: 15, prompt_tokens: 25, total_tokens: 40 },
      } as any);

    const onUsage = vi.fn();
    const result = await instance.generateObject(
      {
        ...generateObjectPayload,
        model: 'mistral-large-latest',
        responseApi: false,
      },
      { onUsage },
    );

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.stream).toBeUndefined();
    expect(requestPayload.stream_options).toBeUndefined();
    expect(result).toEqual({ summary: 'Preserved usage', title: 'Ok' });
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        totalInputTokens: 25,
        totalOutputTokens: 15,
        totalTokens: 40,
      }),
    );
  });

  it('should stay non-streaming for models in disableStreamModels', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValue({
        choices: [{ message: { content: '{"title":"O1","summary":"Non-stream"}' } }],
      } as any);

    const result = await instance.generateObject({
      ...generateObjectPayload,
      model: 'o1',
      responseApi: false,
    });

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.stream).toBeUndefined();
    expect(requestPayload.stream_options).toBeUndefined();
    expect(result).toEqual({ summary: 'Non-stream', title: 'O1' });
  });

  it('should strip stream_options if provider handlePayload disables streaming', async () => {
    const NonStreamRuntime = createOpenAICompatibleRuntime({
      baseURL: 'https://api.test.com/v1',
      generateObject: {
        handlePayload: (_payload, requestPayload) => ({
          ...requestPayload,
          stream: false,
        }),
      },
      provider: 'testprovider',
    });
    const instance = new NonStreamRuntime({ apiKey: 'test' });
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValue({
        choices: [{ message: { content: '{"title":"OptOut","summary":"No stream"}' } }],
      } as any);

    const result = await instance.generateObject({
      ...generateObjectPayload,
      model: 'gpt-4o',
      responseApi: false,
    });

    const requestPayload = createMock.mock.calls[0][0] as any;
    expect(requestPayload.stream).toBe(false);
    expect(requestPayload.stream_options).toBeUndefined();
    expect(result).toEqual({ summary: 'No stream', title: 'OptOut' });
  });

  it('should fall back to tool calling when an in-stream error rejects json_schema', async () => {
    const instance = createInstance();
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValueOnce(
        createMockStream([
          { error: { message: 'This response_format type is unavailable now' } },
        ]) as any,
      )
      .mockResolvedValueOnce(
        createMockStream([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      function: {
                        arguments: '{"title":"Fallback","summary":"Recovered"}',
                        name: 'task_topic_handoff',
                      },
                      id: 'call_fb',
                      index: 0,
                      type: 'function',
                    },
                  ],
                },
                index: 0,
              },
            ],
          },
        ]) as any,
      );

    const result = await instance.generateObject({ ...generateObjectPayload, model: 'big-pickle' });

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ summary: 'Recovered', title: 'Fallback' });
  });

  it('should respect chatCompletion.handlePayload non-streaming opt-out without leaking chat-only mutations', async () => {
    const ToolNonStreamRuntime = createOpenAICompatibleRuntime({
      baseURL: 'https://api.test.com/v1',
      chatCompletion: {
        handlePayload: (payload) =>
          ({
            ...payload,
            extraChatOnlyField: 'should-not-leak',
            stream: !payload.tools,
          }) as any,
      },
      provider: 'testprovider',
    });
    const instance = new ToolNonStreamRuntime({ apiKey: 'test' });
    const createMock = vi
      .spyOn((instance as any).client.chat.completions, 'create')
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  function: { arguments: '{"city":"Tokyo"}', name: 'get_weather' },
                  id: 'call_1',
                  type: 'function',
                },
              ],
            },
          },
        ],
      } as any)
      .mockResolvedValueOnce(
        createMockStream([
          { choices: [{ delta: { content: '{"title":"Ok","summary":"Streamed"}' }, index: 0 }] },
        ]) as any,
      );

    // Request with tools: chatCompletion.handlePayload returns stream: false -> stay non-streaming
    const toolResult = await instance.generateObject({
      messages: [{ content: 'Weather', role: 'user' as const }],
      model: 'gpt-4o',
      responseApi: false,
      tools: [
        {
          function: {
            name: 'get_weather',
            parameters: { properties: { city: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
      ],
    });

    const toolRequest = createMock.mock.calls[0][0] as any;
    expect(toolRequest.stream).toBeUndefined();
    expect(toolRequest.stream_options).toBeUndefined();
    expect(toolRequest.extraChatOnlyField).toBeUndefined();
    expect(toolResult).toEqual([{ arguments: { city: 'Tokyo' }, name: 'get_weather' }]);

    // Request without tools (json_schema): still streams
    const schemaResult = await instance.generateObject({
      ...generateObjectPayload,
      model: 'gpt-4o',
      responseApi: false,
    });

    const schemaRequest = createMock.mock.calls[1][0] as any;
    expect(schemaRequest.stream).toBe(true);
    expect(schemaRequest.stream_options).toEqual({ include_usage: true });
    expect(schemaRequest.extraChatOnlyField).toBeUndefined();
    expect(schemaResult).toEqual({ summary: 'Streamed', title: 'Ok' });
  });

  it('should separate sequential indexless tool_calls with distinct ids', async () => {
    const instance = createInstance();
    vi.spyOn((instance as any).client.chat.completions, 'create').mockResolvedValue(
      createMockStream([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    function: { arguments: '{"city":"Paris"}', name: 'get_weather' },
                    id: 'call_1',
                    type: 'function',
                  },
                ],
              },
              index: 0,
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    function: { arguments: '{"tz":"CET"}', name: 'get_time' },
                    id: 'call_2',
                    type: 'function',
                  },
                ],
              },
              index: 0,
            },
          ],
        },
      ]) as any,
    );

    const result = await instance.generateObject({
      messages: [{ content: 'Weather and time', role: 'user' as const }],
      model: 'gpt-4o',
      responseApi: false,
      tools: [
        {
          function: {
            name: 'get_weather',
            parameters: { properties: { city: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
        {
          function: {
            name: 'get_time',
            parameters: { properties: { tz: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
      ],
    });

    expect(result).toEqual([
      { arguments: { city: 'Paris' }, name: 'get_weather' },
      { arguments: { tz: 'CET' }, name: 'get_time' },
    ]);
  });
});
