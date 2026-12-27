// @vitest-environment node
import { LOBE_DEFAULT_MODEL_LIST } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import {
  createSignatureChannelId,
  createSignatureScope,
  serializeScopedSignature,
} from '../utils/signatureScope';
import { LobeAzureAI } from './azureai';
import { LobeCerebrasAI } from './cerebras';
import { LobeCloudflareAI } from './cloudflare';
import { LobeGroq } from './groq';
import { LobeMinimaxOpenAI } from './minimax';
import { LobeMinimaxCodingPlanAI } from './minimaxCodingPlan';
import { LobeMistralAI } from './mistral';
import { LobeOllamaAI } from './ollama';
import { LobeOpenAI } from './openai';
import { isResponsesAPIModel } from './openai/modelId';
import { LobeQwenAI } from './qwen';
import { supportsPreserveThinkingParam } from './qwen/modelId';
import { LobeSuperGrokAI } from './superGrok';
import { LobeXAI } from './xai';
import { LobeXiaomiMiMoAI } from './xiaomimimo';
import { LobeZhipuAI } from './zhipu';
import { supportsClearThinkingParam } from './zhipu/modelId';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

const API_KEY = 'test-key';

const thinkingModels = (providerId: string) =>
  LOBE_DEFAULT_MODEL_LIST.filter(
    (model) =>
      model.providerId === providerId && model.type === 'chat' && model.abilities?.reasoning,
  ).map((model) => model.id);

/** The second request of a tool call: the first step's reasoning is in the history. */
const toolStepPayload = (model: string, reasoning: unknown, preserveThinking?: boolean) =>
  ({
    messages: [
      { content: 'What is the weather?', role: 'user' },
      {
        content: '',
        reasoning,
        role: 'assistant',
        tool_calls: [
          { function: { arguments: '{}', name: 'weather' }, id: 'call_1', type: 'function' },
        ],
      },
      { content: 'Sunny', role: 'tool', tool_call_id: 'call_1' },
    ],
    model,
    preserveThinking,
  }) as any;

const captureRequest = async (Runtime: any, payload: any) => {
  const runtime = new Runtime({ apiKey: API_KEY });
  const chat = vi
    .spyOn(runtime.client.chat.completions, 'create')
    .mockResolvedValue(new ReadableStream() as never);
  const responses = vi
    .spyOn(runtime.client.responses, 'create')
    .mockResolvedValue(new ReadableStream() as never);
  await runtime.chat(payload);

  return { chat: chat.mock.calls[0]?.[0] as any, responses: responses.mock.calls[0]?.[0] as any };
};

/** Every thinking model shows the user a switch; these runtimes must honor it for each one. */
describe('thinking models replay earlier reasoning', () => {
  describe.each([
    ['openai', LobeOpenAI, 'https://api.openai.com/v1'],
    ['xai', LobeXAI, 'https://api.x.ai/v1'],
    ['supergrok', LobeSuperGrokAI, 'https://api.x.ai/v1'],
  ])('%s sends the encrypted reasoning item', (providerId, Runtime, baseURL) => {
    const models = thinkingModels(providerId).filter(
      // Chat Completions has no field for OpenAI reasoning.
      (id) => providerId !== 'openai' || isResponsesAPIModel(id),
    );

    it('has models to check', () => expect(models.length).toBeGreaterThan(0));

    it.each(models)('%s', async (model) => {
      const scope = await createSignatureScope({
        kind: 'reasoning',
        model,
        protocol: 'responses',
        source: {
          apiType: 'openai',
          channelId: await createSignatureChannelId(baseURL, API_KEY),
          provider: providerId,
        },
      });
      const encrypted = serializeScopedSignature('opaque-state', scope, 'reasoning');

      const { responses } = await captureRequest(
        Runtime,
        toolStepPayload(
          model,
          {
            responseItems: [
              { encrypted_content: encrypted, id: 'rs_1', summary: [], type: 'reasoning' },
            ],
          },
          true,
        ),
      );

      expect(responses.store).toBe(false);
      expect(responses.input.map((item: any) => item.type ?? item.role)).toEqual([
        'user',
        'reasoning',
        'function_call',
        'function_call_output',
      ]);
      expect(responses.input[1]).toMatchObject({ encrypted_content: 'opaque-state', id: 'rs_1' });
      expect(responses).not.toHaveProperty('preserveThinking');
    });
  });

  describe.each([
    ['qwen', LobeQwenAI],
    ['zhipu', LobeZhipuAI],
    ['minimax', LobeMinimaxOpenAI],
    ['minimaxcodingplan', LobeMinimaxCodingPlanAI],
    ['xiaomimimo', LobeXiaomiMiMoAI],
  ])('%s sends the reasoning text', (providerId, Runtime) => {
    const models = thinkingModels(providerId);

    it('has models to check', () => expect(models.length).toBeGreaterThan(0));

    it.each(models)('%s', async (model) => {
      const { chat } = await captureRequest(
        Runtime,
        toolStepPayload(model, { content: 'I should check the weather' }, true),
      );
      const assistant = chat.messages[1];

      expect(assistant.reasoning_content ?? assistant.reasoning_details?.[0]?.text).toBe(
        'I should check the weather',
      );
      expect(chat.preserve_thinking).toBe(
        providerId === 'qwen' && supportsPreserveThinkingParam(model) ? true : undefined,
      );
      expect(chat.thinking?.clear_thinking).toBe(
        providerId === 'zhipu' && supportsClearThinkingParam(model) ? false : undefined,
      );
      expect(chat).not.toHaveProperty('preserveThinking');
    });
  });

  describe.each([
    ['cerebras', LobeCerebrasAI, [...thinkingModels('cerebras'), 'zai-glm-5.3-flash']],
    ['groq', LobeGroq, thinkingModels('groq')],
  ])('%s sends the reasoning text as `reasoning`', (_, Runtime, models) => {
    it.each(models)('%s', async (model) => {
      const { chat } = await captureRequest(
        Runtime,
        toolStepPayload(model, { content: 'I should check the weather' }, true),
      );

      expect(chat.messages[1]).toEqual({
        content: '',
        reasoning: 'I should check the weather',
        role: 'assistant',
        tool_calls: [expect.objectContaining({ id: 'call_1' })],
      });
    });

    it('sends nothing without earlier reasoning', async () => {
      const { chat } = await captureRequest(Runtime, toolStepPayload(models[0], undefined));

      expect(chat.messages[1]).not.toHaveProperty('reasoning');
      expect(chat.messages[1]).not.toHaveProperty('reasoning_content');
    });
  });

  describe('mistral sends the reasoning text as a thinking part', () => {
    const thinkingPart = {
      thinking: [{ text: 'I should check the weather', type: 'text' }],
      type: 'thinking',
    };

    it.each([
      ['', []],
      ['Checking', [{ text: 'Checking', type: 'text' }]],
      [
        [
          { signature: 's', thinking: 'I should check the weather', type: 'thinking' },
          { text: 'Checking', type: 'text' },
        ],
        [{ text: 'Checking', type: 'text' }],
      ],
    ])('content %j', async (content, rest) => {
      const payload = toolStepPayload(
        'mistral-medium-3.5',
        { content: 'I should check the weather' },
        true,
      );
      payload.messages[1].content = content;
      const { chat } = await captureRequest(LobeMistralAI, payload);

      expect(chat.messages[1].content).toEqual([thinkingPart, ...rest]);
      expect(chat.messages[1]).not.toHaveProperty('reasoning');
    });
  });

  it('ollama sends the reasoning text as `thinking`', async () => {
    const runtime = new LobeOllamaAI({ baseURL: 'https://ollama.test' });
    const chat = vi
      .spyOn((runtime as any).client, 'chat')
      .mockResolvedValue((async function* () {})() as never);
    await runtime.chat(toolStepPayload('gpt-oss:20b', { content: 'I should check' }, true));

    const { messages } = chat.mock.calls[0][0] as any;
    expect(messages[1]).toEqual({ content: '', role: 'assistant', thinking: 'I should check' });
    expect(messages[0]).toEqual({ content: 'What is the weather?', role: 'user' });
  });

  describe.each([
    ['unsigned', { content: 'secret thought' }, 'calling'],
    [
      'signed',
      { content: 'secret thought', signature: 'sig' },
      [
        { signature: 'sig', thinking: 'secret thought', type: 'thinking' },
        { text: 'calling', type: 'text' },
      ],
    ],
  ])('upstreams without a reasoning field get none of it (%s)', (_, reasoning, content) => {
    const payload = toolStepPayload('some-model', reasoning, true);
    payload.messages[1].content = content;
    payload.dropMismatchedThinking = true;

    const expectClean = (body: any) => {
      expect(JSON.stringify(body)).toContain('calling');
      expect(JSON.stringify(body)).not.toMatch(
        /secret thought|preserveThinking|dropMismatchedThinking|"reasoning"/,
      );
    };

    it('cloudflare', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(''));
      vi.stubGlobal('fetch', fetchMock);
      try {
        await new LobeCloudflareAI({ apiKey: API_KEY, baseURLOrAccountID: 'account' }).chat(
          payload,
        );
      } finally {
        vi.unstubAllGlobals();
      }
      expectClean(JSON.parse(fetchMock.mock.calls[0][1].body));
    });

    it('azureai', async () => {
      const runtime = new LobeAzureAI({ apiKey: API_KEY, baseURL: 'https://test.azure.com' });
      const post = vi.fn(() => {
        throw new Error('stop here');
      });
      vi.spyOn(runtime.client, 'path').mockReturnValue({ post } as any);
      await runtime.chat(payload).catch(() => undefined);
      expectClean((post.mock.calls as any)[0][0].body);
    });
  });

  it.each([
    ['qwen4-max', true],
    ['qwen3.6-plus', true],
    ['kimi-k2.6', true],
    ['kimi-k3', true],
    ['my-deployment', true],
    ['qwen3.5-plus', false],
    ['qwen3-max', false],
    ['qwen-plus', false],
    ['qwq-plus', false],
    ['kimi-k2.5', false],
    ['deepseek-v4-pro', false],
    ['glm-5.2', false],
    ['MiniMax-M2.5', false],
  ])('DashScope takes preserve_thinking for %s: %s', (model, expected) => {
    expect(supportsPreserveThinkingParam(model)).toBe(expected);
  });

  it.each([
    ['glm-5.4', true],
    ['glm-5-turbo', true],
    ['glm-4.7-flashx', true],
    ['accounts/fireworks/models/glm-5p2', true],
    ['my-deployment', true],
    ['glm-4.6', false],
    ['glm-4.5-air', false],
    ['glm-4.6v', false],
    ['glm-5v-turbo', false],
    ['glm-z1-air', false],
  ])('Z.ai takes clear_thinking for %s: %s', (model, expected) => {
    expect(supportsClearThinkingParam(model)).toBe(expected);
  });
});
