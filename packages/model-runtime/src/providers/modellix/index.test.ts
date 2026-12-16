// @vitest-environment node
import type { LobeAgentChatConfig } from '@lobechat/types';
import { modellix, ModelProvider, resolveReasoningEffortSettings } from 'model-bank';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { describe, expect, it, vi } from 'vitest';

import { StructuredOutputError } from '../../core/openaiCompatible/structuredOutput';
import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import type { ChatStreamPayload } from '../../types/chat';
import { applyModelExtendParams } from '../../utils/modelExtendParams';
import * as mediaTransport from '../../utils/ssrfFetch';
import { LobeModellixAI } from './index';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

const baseURL = 'https://llm.modellix.ai/v1';
const starterModel = 'deepseek/deepseek-v4.1-flash';

testProvider({
  Runtime: LobeModellixAI,
  chatModel: starterModel,
  defaultBaseURL: baseURL,
  provider: ModelProvider.Modellix,
});

describe('Modellix provider', () => {
  async function sendConfigured(
    model: string,
    config: LobeAgentChatConfig,
    extra: Partial<ChatStreamPayload> = {},
  ) {
    const card = modellix.find((item) => item.id === model);
    const options = applyModelExtendParams({
      model,
      extendParams: card?.settings?.extendParams,
      reasoningEffort: resolveReasoningEffortSettings(card?.settings?.reasoningEffort),
      chatConfig: config,
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ model, choices: [] }));
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
    await runtime.chat({
      ...(options as Partial<ChatStreamPayload>),
      messages: [{ role: 'user', content: 'Hi' }],
      model,
      responseMode: 'json',
      stream: false,
      ...extra,
    });
    const request = new Request(...fetch.mock.calls[0]);
    expect(request.url).toBe(`${baseURL}/chat/completions`);
    const body = await request.json();
    expect(body.model).toBe(model);
    return body;
  }

  it.each([
    ['~openai/gpt-sol-latest', { reasoningEffort: 'max' }, { reasoning_effort: 'max' }],
    ['~google/gemini-pro-latest', { reasoningEffort: 'medium' }, { reasoning_effort: 'medium' }],
    [
      'anthropic/claude-opus-5',
      { enableAdaptiveThinking: false, reasoningEffort: 'xhigh' },
      { thinking: { type: 'disabled' } },
    ],
    [
      'anthropic/claude-haiku-4.5',
      { enableReasoning: true, reasoningBudgetToken: 4096 },
      { thinking: { type: 'enabled', budget_tokens: 4096 } },
    ],
    ['zai/glm-5.2', { reasoningEffort: 'none' }, { reasoning_effort: 'none' }],
    ['~zai/glm-latest', { reasoningEffort: 'max' }, { reasoning_effort: 'max' }],
    ['zai/glm-4.7-flash', { thinking: 'disabled' }, { thinking: { type: 'disabled' } }],
    ['tencent/hy4', { reasoningEffort: 'none' }, { reasoning_effort: 'none' }],
    ['~qwen/qwen-latest', { reasoningEffort: 'none' }, { reasoning_effort: 'none' }],
    [
      'qwen/qwen3.7-plus',
      { thinking: 'enabled', thinkingBudget: 64_000 },
      { enable_thinking: true, thinking_budget: 64_000 },
    ],
    ['qwen/qwen3.8-max', { thinkingBudget: 0 }, { thinking_budget: 0 }],
    ['qwen/qwen4-max', { thinkingBudget: 262_144 }, { thinking_budget: 262_144 }],
  ] as const)('applies the advertised chat controls for %s', async (model, config, expected) => {
    const body = await sendConfigured(model, config);
    expect(body).toMatchObject(expected);
    expect(body).not.toHaveProperty('thinkingBudget');
  });

  it('does not print chat payloads when debug is requested', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('DEBUG_MODELLIX_CHAT_COMPLETION', '1');
    try {
      await sendConfigured(
        starterModel,
        {},
        { messages: [{ role: 'user', content: 'private-input' }] },
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-input');
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
    }
  });

  it('uses the public tool-choice modes for Claude and keeps unrestricted models independent', async () => {
    const tool = {
      type: 'function',
      function: { name: 'answer', parameters: { type: 'object' } },
    } as const;
    for (const model of [
      'anthropic/claude-fable-5.1',
      'anthropic/claude-fable-5.2',
      'anthropic/claude-sonnet-5.5',
      'anthropic/claude-opus-5.5',
      '~anthropic/claude-fable-latest',
      '~anthropic/claude-sonnet-latest',
      '~anthropic/claude-opus-latest',
    ]) {
      const body = await sendConfigured(model, {}, { tools: [tool], tool_choice: 'required' });
      expect(body.tool_choice).toBe('auto');
      expect(body.messages).toEqual([
        { role: 'system', content: expect.stringContaining('provided tools') },
        { role: 'user', content: 'Hi' },
      ]);
      expect(body.tools).toEqual([tool]);
    }
    const named = await sendConfigured(
      '~anthropic/claude-sonnet-latest',
      {},
      {
        tools: [tool],
        tool_choice: { type: 'function', function: { name: 'answer' } },
      },
    );
    expect(named.tool_choice).toBe('auto');
    expect(named.messages[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining('`answer`'),
    });
    for (const choice of ['auto', 'none'] as const) {
      const body = await sendConfigured(
        'anthropic/claude-opus-5.5',
        {},
        { tools: [tool], tool_choice: choice },
      );
      expect(body.tool_choice).toBe(choice);
      expect(body.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    }
    expect(
      (
        await sendConfigured(
          '~anthropic/claude-opus-latest',
          {},
          { tools: [tool], tool_choice: 'none' },
        )
      ).tool_choice,
    ).toBe('none');
    expect(
      (
        await sendConfigured(
          'anthropic/claude-opus-5',
          {},
          { tools: [tool], tool_choice: 'required' },
        )
      ).tool_choice,
    ).toBe('required');
  });

  it('requests and validates structured tool output when a Claude model requires automatic tool choice', async () => {
    const tool = {
      type: 'function',
      function: { name: 'answer', parameters: { type: 'object' } },
    } as const;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'one',
                    type: 'function',
                    function: { name: 'answer', arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { role: 'assistant', content: 'plain text' } }] }),
      );
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
    const payload = {
      messages: [{ role: 'user' as const, content: 'Answer.' }],
      model: '~anthropic/claude-opus-latest',
      tools: [tool],
    };
    await expect(runtime.generateObject(payload)).resolves.toEqual([
      { name: 'answer', arguments: { ok: true } },
    ]);
    const body = await new Request(...fetch.mock.calls[0]).json();
    expect(body.tool_choice).toBe('auto');
    expect(body.messages[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining('provided tools'),
    });
    await expect(runtime.generateObject(payload)).rejects.toBeInstanceOf(StructuredOutputError);
  });

  it('uses the GLM output cap and does not accept foreign Kimi controls', async () => {
    const glm = await sendConfigured('~zai/glm-latest', {}, {
      max_completion_tokens: 64,
    } as Partial<ChatStreamPayload>);
    expect(glm.max_tokens).toBe(64);
    expect(glm).not.toHaveProperty('max_completion_tokens');
    const kimi = await sendConfigured(
      '~moonshot/kimi-latest',
      {},
      {
        reasoning_effort: 'medium',
        n: 2,
        temperature: 0.3,
        top_p: 0.9,
        thinking: { type: 'disabled' },
        max_tokens: 200,
      },
    );
    expect(kimi.max_completion_tokens).toBe(200);
    for (const key of ['n', 'thinking', 'temperature', 'top_p', 'reasoning_effort', 'max_tokens'])
      expect(kimi).not.toHaveProperty(key);
    expect(
      (await sendConfigured('deepseek/deepseek-v4-flash', {}, { temperature: 0.4 })).temperature,
    ).toBe(0.4);
  });

  it('keeps Qwen budgets in range and mutually exclusive with effort or disabled thinking', async () => {
    const chosen = await sendConfigured('~qwen/qwen-latest', {
      reasoningEffort: 'xhigh',
      thinkingBudget: 500,
    });
    expect(chosen.thinking_budget).toBe(500);
    expect(chosen).not.toHaveProperty('reasoning_effort');
    const off = await sendConfigured('qwen/qwen3.8-flash', {
      thinking: 'disabled',
      thinkingBudget: 512,
    });
    expect(off.enable_thinking).toBe(false);
    expect(off).not.toHaveProperty('reasoning_effort');
    expect(off).not.toHaveProperty('thinking_budget');
    for (const budget of [0, 262_145]) {
      expect(await sendConfigured('qwen/qwen4-max', { thinkingBudget: budget })).not.toHaveProperty(
        'thinking_budget',
      );
    }
  });

  it('sends Gemini audio using a supported Chat Completions input part', async () => {
    const body = await sendConfigured(
      '~google/gemini-flash-latest',
      {},
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,UklGRgAAAABXQVZF' } },
            ],
          },
        ],
      },
    );
    expect(body.messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'UklGRgAAAABXQVZF', format: 'wav' } },
    ]);
  });

  it.each(['moonshot/kimi-k3', 'moonshot/kimi-k3.1-pro', '~moonshot/kimi-latest'])(
    'omits disabled sampling fields for %s',
    async (model) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(Response.json({ model, choices: [] }));
      const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
      await runtime.chat({
        model,
        messages: [{ role: 'user', content: 'Hi' }],
        responseMode: 'json',
        stream: false,
        temperature: 0.4,
        top_p: 0.7,
        frequency_penalty: 0.3,
        presence_penalty: 0.2,
        reasoning_effort: 'high',
      });
      const body = await new Request(...fetch.mock.calls[0]).json();
      expect(body.reasoning_effort).toBe('high');
      for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'])
        expect(body).not.toHaveProperty(key);
    },
  );
  it.each(['moonshot/kimi-k3', 'moonshot/kimi-k3.1-pro', '~moonshot/kimi-latest'])(
    'sends the default max effort and honors a saved high effort for %s',
    async (model) => {
      expect((await sendConfigured(model, {})).reasoning_effort).toBe('max');
      expect((await sendConfigured(model, { reasoningEffort: 'high' })).reasoning_effort).toBe(
        'high',
      );
    },
  );

  it('inlines the video before formatting it for Modellix when self-hosted video encoding is enabled', async () => {
    vi.stubEnv('LLM_VISION_VIDEO_USE_BASE64', '1');
    const readMedia = vi
      .spyOn(mediaTransport, 'ssrfFetch')
      .mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'video/webm' } }),
      );
    try {
      const url = 'https://example.com/private-clip?signature=test';
      const body = await sendConfigured(
        '~moonshot/kimi-latest',
        {},
        {
          messages: [{ content: [{ type: 'video_url', video_url: { url } }], role: 'user' }],
        },
      );
      expect(readMedia.mock.calls.map(([requested]) => requested)).toEqual([url]);
      expect(body.messages[0].content).toEqual([
        { file: { file_id: 'data:video/webm;base64,AQID', format: 'video/webm' }, type: 'file' },
      ]);
    } finally {
      readMedia.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    {
      model: 'moonshot/kimi-k3.1-pro',
      part: { type: 'video_url' as const, video_url: { url: 'data:video/mp4;base64,AAAA' } },
      expected: {
        type: 'file',
        file: { file_id: 'data:video/mp4;base64,AAAA', format: 'video/mp4' },
      },
    },
    {
      model: '~google/gemini-flash-latest',
      part: {
        type: 'audio_url' as const,
        audio_url: { url: 'data:audio/wav;base64,UklGRgAAAABXQVZF' },
      },
      expected: { type: 'input_audio', input_audio: { data: 'UklGRgAAAABXQVZF', format: 'wav' } },
    },
  ])('converts media for $model in structured chat requests', async ({ model, part, expected }) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              tool_calls: [{ type: 'function', function: { name: 'answer', arguments: '{}' } }],
            },
          },
        ],
      }),
    );
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
    await runtime.generateObject({
      // @ts-expect-error Exercise untyped media input beyond the text-only structured API.
      messages: [{ role: 'user', content: [part] }],
      model,
      tools: [{ type: 'function', function: { name: 'answer', parameters: { type: 'object' } } }],
    });
    const body = await new Request(...fetch.mock.calls[0]).json();
    expect(body.messages.at(-1).content).toEqual([expected]);
  });

  it.each([
    ['moonshot/kimi-k3.1-pro', 'chat', 'video'],
    ['custom-video-model', 'chat', 'video'],
    ['moonshot/kimi-k3.1-pro', 'responses', 'video'],
    ['moonshot/kimi-k3.1-pro', 'structured', 'video'],
    ['moonshot/kimi-k3.1-pro', 'response-tools', 'video'],
    ['moonshot/kimi-k3.1-pro', 'response-schema', 'video'],
    ['~google/gemini-flash-latest', 'chat', 'audio'],
    ['~google/gemini-flash-latest', 'structured', 'audio'],
    ['~google/gemini-flash-latest', 'chat', 'image'],
  ])('protects signed URLs in %s %s %s failures', async (model, mode, kind) => {
    vi.stubEnv('LLM_VISION_IMAGE_USE_BASE64', '1');
    vi.stubEnv('LLM_VISION_VIDEO_USE_BASE64', '1');
    const url = 'https://example.com/private-clip.mp4?signature=test';
    const readMedia = vi
      .spyOn(mediaTransport, 'ssrfFetch')
      .mockRejectedValue(new Error(`Download failed for ${url}`));
    const loggedError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const loggedWarning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const transport = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ choices: [] }));
    try {
      const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch: transport });
      const part =
        kind === 'audio'
          ? { type: 'audio_url' as const, audio_url: { url } }
          : kind === 'image'
            ? { type: 'image_url' as const, image_url: { url } }
            : { type: 'video_url' as const, video_url: { url } };
      const messages = [{ content: [part], role: 'user' as const }];
      const request =
        mode === 'chat' || mode === 'responses'
          ? runtime.chat({
              ...(mode === 'responses' && { apiMode: 'responses' as const }),
              messages,
              model,
              responseMode: 'json',
              stream: false,
            })
          : runtime.generateObject({
              // @ts-expect-error Signed media URLs must stay private even for out-of-contract input.
              messages,
              model,
              responseApi: mode !== 'structured',
              ...(mode === 'response-schema'
                ? {
                    schema: { name: 'answer', schema: { type: 'object' as const, properties: {} } },
                  }
                : {
                    tools: [
                      {
                        type: 'function' as const,
                        function: { name: 'answer', parameters: { type: 'object' as const } },
                      },
                    ],
                  }),
            });
      const failure = await request.then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeDefined();
      const details = failure instanceof Error ? failure.message : JSON.stringify(failure);
      expect(details).toContain('could not be inlined');
      expect(details).not.toContain(url);
      expect(failure).not.toHaveProperty('cause.message', expect.stringContaining(url));
      expect(transport).not.toHaveBeenCalled();
      const logs = [...loggedError.mock.calls, ...loggedWarning.mock.calls];
      expect(logs.flat().map(String).join('\n')).not.toContain(url);
      expect(logs.length).toBeLessThanOrEqual(1);
    } finally {
      loggedError.mockRestore();
      loggedWarning.mockRestore();
      readMedia.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('keeps the original video format for a custom model', async () => {
    const part = { type: 'video_url' as const, video_url: { url: 'https://example.com/clip.mp4' } };
    const body = await sendConfigured(
      'custom-video-model',
      {},
      {
        messages: [{ content: [part], role: 'user' }],
      },
    );
    expect(body.messages[0].content).toEqual([part]);
  });

  it('keeps video from a tool result attached after the tool message', async () => {
    const url = 'data:video/mp4;base64,AQID';
    const body = await sendConfigured(
      'moonshot/kimi-k3.1-pro',
      {},
      {
        messages: [
          {
            content: '',
            role: 'assistant',
            tool_calls: [
              { function: { arguments: '{}', name: 'readFile' }, id: 'call1', type: 'function' },
            ],
          },
          {
            content: [
              { text: 'Clip', type: 'text' },
              { type: 'video_url', video_url: { url } },
            ],
            role: 'tool',
            tool_call_id: 'call1',
          },
        ],
      },
    );
    expect(body.messages.map((message: { role: string }) => message.role)).toEqual([
      'assistant',
      'tool',
      'user',
    ]);
    expect(body.messages[1]).toMatchObject({ content: 'Clip', tool_call_id: 'call1' });
    expect(body.messages[2].content).toContainEqual({
      file: { file_id: url, format: 'video/mp4' },
      type: 'file',
    });
  });

  it('sends video files and preserves image and text parts on Kimi K3.1 Pro', async () => {
    const model = 'moonshot/kimi-k3.1-pro';
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ model, choices: [] }));
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
    const text = { type: 'text' as const, text: 'Summarize these attachments.' };
    const image = {
      type: 'image_url' as const,
      image_url: { url: 'https://example.com/frame.jpg' },
    };
    const video = 'https://example.com/clip.mp4?download=1';
    const inline = 'data:video/webm;base64,AAAA';
    await runtime.chat({
      model,
      responseMode: 'json',
      stream: false,
      messages: [
        {
          role: 'user',
          content: [
            text,
            image,
            { type: 'video_url', video_url: { url: video } },
            { type: 'video_url', video_url: { url: inline } },
          ],
        },
      ],
    });
    const body = await new Request(...fetch.mock.calls[0]).json();
    expect(body.messages[0].content).toEqual([
      text,
      image,
      { type: 'file', file: { file_id: video, format: 'video/mp4' } },
      { type: 'file', file: { file_id: inline, format: 'video/webm' } },
    ]);
  });
  it.each(['none', 'low', 'high', 'max'] as const)(
    'sends the selected DeepSeek effort %s',
    async (effort) => {
      const card = modellix.find(({ id }) => id === starterModel);
      const options = applyModelExtendParams({
        chatConfig: { reasoningEffort: effort } as LobeAgentChatConfig,
        extendParams: card?.settings?.extendParams,
        reasoningEffort: resolveReasoningEffortSettings(card?.settings?.reasoningEffort),
        model: starterModel,
      }) as Pick<ChatStreamPayload, 'thinking' | 'reasoning_effort'>;
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        Response.json({
          choices: [{ message: { content: 'OK', role: 'assistant' } }],
          model: starterModel,
        }),
      );
      const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
      await runtime.chat({
        ...options,
        messages: [{ content: 'Hi', role: 'user' }],
        model: starterModel,
        responseMode: 'json',
        stream: false,
      });
      const request = new Request(...fetch.mock.calls[0]);
      const body = await request.json();
      expect(request.url).toBe(`${baseURL}/chat/completions`);
      expect(body.model).toBe(starterModel);
      expect(body.thinking).toEqual({ type: effort === 'none' ? 'disabled' : 'enabled' });
      if (effort === 'none') expect(body).not.toHaveProperty('reasoning_effort');
      else expect(body.reasoning_effort).toBe(effort);
    },
  );

  it('expects a selected connection-check model and sends the chosen ID with auth', async () => {
    const config = getDefaultModelProviderList().find(({ id }) => id === ModelProvider.Modellix);
    expect(config).toBeDefined();
    expect(config?.checkModel).toBeUndefined();
    expect(modellix.some(({ id, enabled }) => id === starterModel && enabled)).toBe(true);

    const chosenModel = 'moonshot/kimi-k3.1-pro';
    const completion = {
      choices: [
        {
          finish_reason: 'stop',
          index: 0,
          message: { content: 'OK', role: 'assistant' },
        },
      ],
      created: 1,
      id: 'chatcmpl-modellix',
      model: chosenModel,
      object: 'chat.completion',
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(completion));
    const runtime = new providerRuntimeMap[ModelProvider.Modellix]({ apiKey: 'test-key', fetch });

    const response = await runtime.chat({
      messages: [{ content: 'Hi', role: 'user' }],
      model: chosenModel,
      responseMode: 'json',
      stream: false,
    });

    expect(await response.json()).toEqual(completion);
    const request = new Request(...fetch.mock.calls[0]);
    expect(request.url).toBe(`${baseURL}/chat/completions`);
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer test-key');
    await expect(request.json()).resolves.toMatchObject({ model: chosenModel, stream: false });
  });

  it('streams a Kimi reply and replays the reasoning for a preceding tool call', async () => {
    const model = 'moonshot/kimi-k3.1-pro';
    const chunk = {
      choices: [{ delta: { content: 'Tool result received' }, finish_reason: 'stop', index: 0 }],
      created: 1,
      id: 'chatcmpl-modellix',
      model,
      object: 'chat.completion.chunk',
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });
    const toolCall = {
      function: { arguments: '{}', name: 'lookup' },
      id: 'call-1',
      type: 'function',
    };

    const response = await runtime.chat({
      messages: [
        { content: 'Look up the value', role: 'user' },
        {
          content: '',
          reasoning: { content: 'I should look up the value' },
          role: 'assistant',
          tool_calls: [toolCall],
        },
        { content: '42', role: 'tool', tool_call_id: toolCall.id },
      ],
      model,
      reasoning_effort: 'high',
      stream: true,
    });

    expect(await response.text()).toContain('Tool result received');
    const [input, init] = fetch.mock.calls[0];
    const request = new Request(input, init);
    expect(request.url).toBe(`${baseURL}/chat/completions`);
    const payload = await request.json();
    expect(payload).toMatchObject({ model, reasoning_effort: 'high', stream: true });
    expect(payload.messages[1]).toMatchObject({
      reasoning_content: 'I should look up the value',
      role: 'assistant',
      tool_calls: [toolCall],
    });
    expect(payload.messages[2]).toMatchObject({ role: 'tool', tool_call_id: toolCall.id });
  });

  it('lists authenticated model IDs using only Modellix pricing and capabilities', async () => {
    const foreignId = 'openai/gpt-4o';
    const unknownId = 'new/model';
    const alias = '~zai/glm-latest';
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        data: [starterModel, foreignId, unknownId, alias].map((id) => ({
          id,
          object: 'model',
          ...(id === unknownId ? { name: 'New Modellix model' } : {}),
        })),
        object: 'list',
      }),
    );
    const runtime = new LobeModellixAI({ apiKey: 'test-key', fetch });

    await expect(runtime.models()).resolves.toEqual([
      expect.objectContaining({
        functionCall: true,
        id: starterModel,
        pricing: expect.objectContaining({
          units: expect.arrayContaining([
            expect.objectContaining({ name: 'textInput', rate: 0.3 }),
          ]),
        }),
        reasoning: true,
        settings: {
          reasoningEffort: {
            controlsThinking: true,
            default: 'high',
            levels: ['none', 'low', 'high', 'max'],
          },
        },
        vision: true,
      }),
      { id: foreignId, type: 'chat' },
      { id: unknownId, type: 'chat', displayName: 'New Modellix model' },
      expect.objectContaining({ id: alias, displayName: 'GLM Latest', video: true, vision: true }),
    ]);
    const request = new Request(...fetch.mock.calls[0]);
    expect(request.url).toBe(`${baseURL}/models`);
    expect(request.method).toBe('GET');
    expect(request.headers.get('authorization')).toBe('Bearer test-key');
  });
});
