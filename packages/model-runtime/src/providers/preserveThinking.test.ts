// @vitest-environment node
import { LOBE_DEFAULT_MODEL_LIST } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { processMultiProviderModelList } from '../utils/modelParse';
import {
  createSignatureChannelId,
  createSignatureScope,
  serializeScopedSignature,
} from '../utils/signatureScope';
import { LobeMinimaxOpenAI } from './minimax';
import { LobeMinimaxCodingPlanAI } from './minimaxCodingPlan';
import { LobeOpenAI } from './openai';
import { isResponsesAPIModel } from './openai/modelId';
import { LobeQwenAI } from './qwen';
import { LobeSuperGrokAI } from './superGrok';
import { LobeXAI } from './xai';
import { LobeXiaomiMiMoAI } from './xiaomimimo';
import { LobeZhipuAI } from './zhipu';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

const API_KEY = 'test-key';

const declaringModels = (providerId: string) =>
  LOBE_DEFAULT_MODEL_LIST.filter(
    (model) =>
      model.providerId === providerId && model.settings?.extendParams?.includes('preserveThinking'),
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

/**
 * A card that declares `preserveThinking` shows the user a switch, so the runtime behind
 * it must put the replayed reasoning on the wire for every such model.
 */
describe('models that declare preserveThinking replay earlier reasoning', () => {
  describe.each([
    ['openai', LobeOpenAI, 'https://api.openai.com/v1'],
    ['xai', LobeXAI, 'https://api.x.ai/v1'],
    ['supergrok', LobeSuperGrokAI, 'https://api.x.ai/v1'],
  ])('%s sends the encrypted reasoning item', (providerId, Runtime, baseURL) => {
    const models = declaringModels(providerId);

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

  it('only offers the switch on OpenAI models that run on the Responses API', () => {
    // Chat Completions has no field for OpenAI reasoning, so the switch would do nothing there.
    expect(declaringModels('openai').filter((id) => !isResponsesAPIModel(id))).toEqual([]);
  });

  describe.each([
    ['qwen', LobeQwenAI, { preserve_thinking: true }],
    ['zhipu', LobeZhipuAI, { thinking: { clear_thinking: false } }],
    ['minimax', LobeMinimaxOpenAI, {}],
    ['minimaxcodingplan', LobeMinimaxCodingPlanAI, {}],
    ['xiaomimimo', LobeXiaomiMiMoAI, {}],
  ])('%s sends the reasoning text', (providerId, Runtime, expected) => {
    const models = declaringModels(providerId);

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
      expect(chat).toMatchObject(expected);
      expect(chat).not.toHaveProperty('preserveThinking');
    });
  });

  it.each(['MiniMax-M4', 'mimo-v2.6-pro', 'qwen4-max'])(
    'offers %s on LobeBase but not on gateways whose route drops the reasoning',
    async (id) => {
      const declares = async (provider: 'aihubmix' | 'lobebase' | 'newapi') => {
        const [model] = await processMultiProviderModelList([{ id }], provider);
        return !!model.settings?.extendParams?.includes('preserveThinking');
      };

      expect(await declares('lobebase')).toBe(true);
      expect(await declares('newapi')).toBe(false);
      expect(await declares('aihubmix')).toBe(false);
    },
  );
});
