import type { CallLLMPayload } from '@lobechat/agent-runtime';
import { MessagesEngine } from '@lobechat/context-engine';
import { readFrozenModelFacts } from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createServerModelParamsProviders } from '@/server/modules/Mecha/ModelParams/providers';

import type { RuntimeExecutorContext } from '../context';
import { resolveServerCallLlmContextHints } from './serverCallLlmContextHints';

const contextHintsInput = (
  ctx: RuntimeExecutorContext,
  llmPayload: CallLLMPayload,
): Parameters<typeof resolveServerCallLlmContextHints>[0] => ({
  ctx,
  world: { agent: { chatConfig: {} } },
  llmPayload,
  model: 'gpt-4',
  provider: 'openai',
});

const topicReasoningConfig = () => ({
  metadata: { reasoningConfig: { reasoningEffort: 'high' } },
  model: 'gpt-4',
  provider: 'openai',
});

const loadModelsMock = vi.hoisted(() => vi.fn());
const findByIdAndProviderMock = vi.hoisted(() => vi.fn());
const getModelReasoningConfigMock = vi.hoisted(() => vi.fn());
const resolveExecutionModelIdMock = vi.hoisted(() =>
  vi.fn(async ({ model }: { model: string }) => model),
);

vi.mock('@/business/client/model-bank/loadModels', () => ({
  loadModels: loadModelsMock,
}));

vi.mock('@/business/server/resolveExecutionModel', () => ({
  resolveExecutionModelId: resolveExecutionModelIdMock,
}));

vi.mock('@/database/models/aiModel', () => ({
  AiModelModel: class {
    findByIdAndProvider = findByIdAndProviderMock;
    getModelReasoningConfig = getModelReasoningConfigMock;
  },
}));

const findTopicByIdMock = vi.hoisted(() => vi.fn());
const topicModelCtorMock = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    constructor(...args: unknown[]) {
      topicModelCtorMock(...args);
    }
    findById = findTopicByIdMock;
  },
}));

const createCtx = (): RuntimeExecutorContext =>
  ({
    messageModel: {} as RuntimeExecutorContext['messageModel'],
    operationId: 'operation-1',
    serverDB: {} as RuntimeExecutorContext['serverDB'],
    stepIndex: 0,
    streamManager: {} as RuntimeExecutorContext['streamManager'],
    toolExecutionService: {} as RuntimeExecutorContext['toolExecutionService'],
    userId: 'user-1',
  }) satisfies RuntimeExecutorContext;

const llmPayload = { messages: [] } as unknown as CallLLMPayload;

beforeEach(() => {
  vi.clearAllMocks();

  loadModelsMock.mockResolvedValue([
    {
      abilities: {},
      displayName: 'GPT-4',
      id: 'gpt-4',
      providerId: 'openai',
      settings: { reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] } },
    },
    {
      abilities: {},
      displayName: 'DeepSeek V4 Pro',
      id: 'deepseek-v4-pro',
      providerId: 'deepseek',
      settings: {
        reasoningEffort: {
          controlsThinking: true,
          default: 'high',
          levels: ['none', 'high', 'max'],
        },
      },
    },
    {
      abilities: {},
      displayName: 'DeepSeek V4 Flash',
      id: 'deepseek-v4-flash',
      providerId: 'deepseek',
      settings: {
        reasoningEffort: {
          controlsThinking: true,
          default: 'high',
          levels: ['none', 'low', 'high', 'max'],
        },
      },
    },
    {
      abilities: {},
      displayName: 'GPT-4o Mini',
      id: 'gpt-4o-mini',
      providerId: 'openai',
      settings: {},
    },
  ]);
  findByIdAndProviderMock.mockResolvedValue(undefined);
  getModelReasoningConfigMock.mockResolvedValue(undefined);
  findTopicByIdMock.mockResolvedValue(undefined);
  resolveExecutionModelIdMock.mockImplementation(async ({ model }: { model: string }) => model);
});

describe('resolveServerCallLlmContextHints - user media capabilities', () => {
  it.each(['lookup failure', 'settings changed'])(
    'preserves discovered vision after %s',
    async (scenario) => {
      if (scenario === 'lookup failure') {
        findByIdAndProviderMock.mockRejectedValue(new Error('Temporary database failure'));
      } else {
        findByIdAndProviderMock.mockResolvedValue({ abilities: { vision: false } });
      }
      const hints = await resolveServerCallLlmContextHints({
        ctx: {
          ...createCtx(),
          modelRuntimeConfig: {
            mediaCapabilities: { vision: true },
            model: 'custom-model',
            provider: 'custom-provider',
          },
        },
        llmPayload,
        model: 'custom-model',
        provider: 'custom-provider',
      });

      expect(hints.capabilities.isCanUseVision('custom-model', 'custom-provider')).toBe(true);
    },
  );

  it.each([
    { model: 'other-model', provider: 'custom-provider' },
    { model: 'custom-model', provider: 'other-provider' },
  ])('does not reuse a snapshot for $model/$provider', async ({ model, provider }) => {
    const hints = await resolveServerCallLlmContextHints({
      ctx: {
        ...createCtx(),
        modelRuntimeConfig: {
          mediaCapabilities: { vision: true },
          model: 'custom-model',
          provider: 'custom-provider',
        },
      },
      llmPayload,
      model,
      provider,
    });

    expect(hints.capabilities.isCanUseVision(model, provider)).toBe(false);
  });

  it('keeps an unknown-model snapshot disabled after settings change', async () => {
    findByIdAndProviderMock.mockResolvedValue({ abilities: { vision: true } });
    const hints = await resolveServerCallLlmContextHints({
      ctx: {
        ...createCtx(),
        modelRuntimeConfig: {
          mediaCapabilities: {},
          model: 'custom-model',
          provider: 'custom-provider',
        },
      },
      llmPayload,
      model: 'custom-model',
      provider: 'custom-provider',
    });

    expect(hints.capabilities.isCanUseVision('custom-model', 'custom-provider')).toBe(false);
  });

  it('keeps custom-model images in the native payload and advertises user-enabled vision', async () => {
    findByIdAndProviderMock.mockResolvedValue({ abilities: { vision: true } });
    const model = 'custom-vision-model';
    const provider = 'custom-provider';
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload,
      model,
      provider,
    });
    const result = await new MessagesEngine({
      capabilities: hints.capabilities,
      messages: [
        {
          content: 'Describe this image',
          createdAt: 1,
          id: 'message-1',
          imageList: [{ id: 'image-1', url: 'https://example.com/image.png' }],
          role: 'user',
          updatedAt: 1,
        } as UIChatMessage,
      ],
      model,
      provider,
    }).process();

    expect
      .soft(result.messages.find((message) => message.role === 'system')?.content)
      .toContain('vision=true');
    expect(result.messages.find((message) => message.role === 'user')?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          image_url: expect.objectContaining({ url: 'https://example.com/image.png' }),
          type: 'image_url',
        }),
      ]),
    );
  });

  it.each(['audio', 'video', 'vision'] as const)(
    'honors a user override for builtin %s capability',
    async (ability) => {
      loadModelsMock.mockResolvedValue([
        { abilities: { [ability]: false }, id: 'model', providerId: 'provider' },
      ]);
      findByIdAndProviderMock.mockResolvedValue({ abilities: { [ability]: true } });
      const hints = await resolveServerCallLlmContextHints({
        ctx: createCtx(),
        llmPayload,
        model: 'model',
        provider: 'provider',
      });
      const selectors = {
        audio: hints.capabilities.isCanUseAudio,
        video: hints.capabilities.isCanUseVideo,
        vision: hints.capabilities.isCanUseVision,
      };
      expect(selectors[ability]('model', 'provider')).toBe(true);
      expect(selectors[ability]('model', 'another-provider')).toBe(false);
    },
  );

  it.each([
    { abilities: { vision: false }, expected: false },
    { abilities: { functionCall: true }, expected: false },
    { abilities: {}, expected: true },
    { abilities: null, expected: true },
    { abilities: undefined, expected: true },
  ])('matches the client abilities replacement for $abilities', async ({ abilities, expected }) => {
    loadModelsMock.mockResolvedValue([
      { abilities: { vision: true }, id: 'model', providerId: 'provider' },
    ]);
    findByIdAndProviderMock.mockResolvedValue({ abilities });
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload,
      model: 'model',
      provider: 'provider',
    });
    expect(hints.capabilities.isCanUseVision('model', 'provider')).toBe(expected);
  });

  it('does not apply the active row to a different model under the same provider', async () => {
    findByIdAndProviderMock.mockResolvedValue({ abilities: { vision: true } });
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload,
      model: 'custom-model',
      provider: 'custom-provider',
    });
    expect(hints.capabilities.isCanUseVision('another-model', 'custom-provider')).toBe(false);
  });
});

describe('resolveServerCallLlmContextHints - topic reasoning pin', () => {
  const ctxWithTopic = () => ({ ...createCtx(), topicId: 'topic-1' });

  it.each([
    ['supervisor', 'high'],
    ['member', 'low'],
  ])('uses group topic reasoning only for its owning agent (%s)', async (id, effort) => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });
    findTopicByIdMock.mockResolvedValue({
      agentId: 'supervisor',
      groupId: 'group-1',
      metadata: { reasoningConfig: { reasoningEffort: 'high' } },
      model: 'gpt-4',
      provider: 'openai',
    });
    const hints = await resolveServerCallLlmContextHints({
      ctx: ctxWithTopic(),
      world: { agent: { id, chatConfig: {} } },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: effort });
  });

  it('should let the topic pin win over the model-instance config', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });
    findTopicByIdMock.mockResolvedValue(topicReasoningConfig());

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(ctxWithTopic(), llmPayload),
    );

    expect(findTopicByIdMock).toHaveBeenCalledWith('topic-1');
    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('should read share-visitor topics too (they carry a senderId)', async () => {
    findTopicByIdMock.mockResolvedValue(topicReasoningConfig());

    await resolveServerCallLlmContextHints(contextHintsInput(ctxWithTopic(), llmPayload));

    expect(topicModelCtorMock).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      undefined,
      undefined,
      { includeShareVisitor: true },
    );
  });

  it('should treat an empty topic pin as the model defaults', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });
    findTopicByIdMock.mockResolvedValue({
      metadata: { reasoningConfig: {} },
      model: 'gpt-4',
      provider: 'openai',
    });

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(ctxWithTopic(), llmPayload),
    );

    // An empty pin runs at the card default, not the instance config
    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });
  });

  it('should ignore a topic pin taken for another model (sub-agent modelOverride)', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });
    findTopicByIdMock.mockResolvedValue({
      metadata: { reasoningConfig: { reasoningEffort: 'high' } },
      model: 'other-model',
      provider: 'openai',
    });

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(ctxWithTopic(), llmPayload),
    );

    expect(getModelReasoningConfigMock).toHaveBeenCalledWith('gpt-4', 'openai');
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'low' });
  });

  it('should fall back to the model-instance config for a legacy topic without a pin', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });
    findTopicByIdMock.mockResolvedValue({ metadata: {}, model: 'gpt-4', provider: 'openai' });

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(ctxWithTopic(), llmPayload),
    );

    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'low' });
  });

  it('should still let explicit sub-agent overrides win over the topic pin', async () => {
    findTopicByIdMock.mockResolvedValue(topicReasoningConfig());

    const hints = await resolveServerCallLlmContextHints({
      ctx: ctxWithTopic(),
      world: {
        agent: {
          chatConfig: {},
          subAgentChatConfigOverride: { reasoningEffort: 'medium' },
        },
      },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });
  });

  it('should not read the topic for models without reasoning extend params', async () => {
    await resolveServerCallLlmContextHints({
      ctx: ctxWithTopic(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4o-mini',
      provider: 'openai',
    });

    expect(findTopicByIdMock).not.toHaveBeenCalled();
  });
});

describe('resolveServerCallLlmContextHints - model-instance reasoning config', () => {
  it.each([
    { preserveThinking: undefined, provider: 'meta', replay: true },
    { preserveThinking: false, provider: 'meta', replay: true },
    { preserveThinking: true, provider: 'meta', replay: true },
    { preserveThinking: undefined, provider: 'openai', replay: true },
    { preserveThinking: false, provider: 'openai', replay: false },
    { preserveThinking: true, provider: 'openai', replay: true },
  ])(
    'should always replay for Meta and follow the saved choice elsewhere ($provider, preserveThinking=$preserveThinking)',
    async ({ preserveThinking, provider, replay }) => {
      const model = 'muse-spark-1.3';
      getModelReasoningConfigMock.mockResolvedValue({ preserveThinking });
      loadModelsMock.mockResolvedValue([
        { abilities: { reasoning: true }, id: model, providerId: provider, settings: {} },
      ]);
      const reasoning = {
        responseItems: [
          {
            encrypted_content:
              'lobe-scoped-state-v1:reasoning:0123456789abcdef0123456789abcdef:opaque',
            id: 'rs_meta',
            summary: [],
            type: 'reasoning',
          },
        ],
      };
      const messages = [
        { content: 'Hello', id: 'user-1', role: 'user' },
        { content: 'Hi', id: 'assistant-1', reasoning, role: 'assistant' },
        { content: 'Continue', id: 'user-2', role: 'user' },
      ];
      const hints = await resolveServerCallLlmContextHints({
        ctx: createCtx(),
        world: { agent: { chatConfig: {} } },
        llmPayload: { messages } as unknown as CallLLMPayload,
        model,
        provider,
      });

      expect(hints.shouldReplayAssistantReasoning).toBe(replay);
      expect(hints.messagesForContext).toEqual([
        messages[0],
        {
          content: 'Hi',
          id: 'assistant-1',
          ...(replay && { reasoning }),
          role: 'assistant',
        },
        messages[2],
      ]);
      expect(messages[1].reasoning).toEqual(reasoning);
    },
  );

  it('should apply the user model-instance reasoning config', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(createCtx(), llmPayload),
    );

    expect(getModelReasoningConfigMock).toHaveBeenCalledWith('gpt-4', 'openai');
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('should resolve extend params from the user DB row for custom models', async () => {
    findByIdAndProviderMock.mockResolvedValue({
      displayName: 'My Custom Reasoner',
      settings: { reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] } },
    });
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'my-custom-model',
      provider: 'custom-provider',
    });

    expect(getModelReasoningConfigMock).toHaveBeenCalledWith('my-custom-model', 'custom-provider');
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('should honor reasoning extend params added to a builtin model via DB settings', async () => {
    // Provider-settings edits store extendParams on the user's own model row;
    // the client merges them over the bundled card, so the server must too
    findByIdAndProviderMock.mockResolvedValue({
      settings: { reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] } },
    });
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4o-mini',
      provider: 'openai',
    });

    expect(getModelReasoningConfigMock).toHaveBeenCalledWith('gpt-4o-mini', 'openai');
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('should keep the card effort control when a row only empties extendParams', async () => {
    // Clearing extendParams in provider settings opts out of the card's extend
    // params, but the effort control lives in `settings.reasoningEffort`, which
    // the row does not override, so it still resolves from the card
    findByIdAndProviderMock.mockResolvedValue({ settings: { extendParams: [] } });
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });

    const hints = await resolveServerCallLlmContextHints(
      contextHintsInput(createCtx(), llmPayload),
    );

    expect(getModelReasoningConfigMock).toHaveBeenCalledWith('gpt-4', 'openai');
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('should skip the reasoning config DB read for models without reasoning extend params', async () => {
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4o-mini',
      provider: 'openai',
    });

    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
    expect(hints.resolvedExtendParams).toEqual({});
  });

  it('should ignore stale reasoning fields left in agent chatConfig', async () => {
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: { reasoningEffort: 'low' } } },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    // The stale agent value is dropped; the card default applies
    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });
  });

  it('should apply extend params from instance config even without agent chatConfig', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'medium' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });
  });

  it('should let explicit sub-agent overrides win over the instance config', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'low' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: {
        agent: {
          chatConfig: {},
          subAgentChatConfigOverride: { reasoningEffort: 'high' },
        },
      },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'high' });
  });

  it('passes the run override on preserveThinking over the user setting', async () => {
    loadModelsMock.mockResolvedValue([
      {
        abilities: {},
        id: 'gpt-4',
        providerId: 'openai',
        settings: { extendParams: ['preserveThinking'] },
      },
    ]);
    getModelReasoningConfigMock.mockResolvedValue({ preserveThinking: true });
    const hintsWith = (preserveThinkingOverride?: boolean | null) =>
      resolveServerCallLlmContextHints({
        ctx: createCtx(),
        world: { agent: { chatConfig: {}, preserveThinkingOverride } },
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
      });

    expect((await hintsWith()).preserveThinkingForPayload).toBe(true);
    expect((await hintsWith(false)).preserveThinkingForPayload).toBe(false);
    expect((await hintsWith(null)).preserveThinkingForPayload).toBeUndefined();
  });

  it('should derive the DeepSeek V4 thinking opt-out from the instance config', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'none' });

    const hints = await resolveServerCallLlmContextHints({
      // stale agent value says 'high', but the instance config opts out
      ctx: createCtx(),
      world: { agent: { chatConfig: { reasoningEffort: 'high' } } },
      llmPayload,
      model: 'deepseek-v4-pro',
      provider: 'deepseek',
    });

    expect(hints.shouldReplayAssistantReasoning).toBe(false);
    expect(hints.resolvedExtendParams).toEqual({ thinking: { type: 'disabled' } });
  });

  it('should derive the DeepSeek V4 GA thinking opt-out from the instance config', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'none' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: { reasoningEffort: 'high' } } },
      llmPayload,
      model: 'deepseek-v4-flash',
      provider: 'deepseek',
    });

    expect(hints.shouldReplayAssistantReasoning).toBe(false);
    expect(hints.resolvedExtendParams).toEqual({ thinking: { type: 'disabled' } });
  });

  it('should keep DeepSeek V4 forced reasoning replay when no opt-out is saved', async () => {
    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'deepseek-v4-pro',
      provider: 'deepseek',
    });

    expect(hints.shouldReplayAssistantReasoning).toBe(true);
  });

  it('should not read the instance config when the ctx has no user scope', async () => {
    const ctx = createCtx();
    ctx.userId = undefined;

    await resolveServerCallLlmContextHints({
      ctx,
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
  });
});

describe('resolveServerCallLlmContextHints - frozen operation facts', () => {
  const frozenCtx = (): RuntimeExecutorContext => ({
    ...createCtx(),
    modelRuntimeConfig: {
      mediaCapabilities: { vision: true },
      modelFacts: {
        cards: [
          {
            abilities: { functionCall: true, vision: true },
            displayName: 'GPT-4 (frozen)',
            id: 'gpt-4',
            reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] },
            knowledgeCutoff: '2024-01',
            providerId: 'openai',
          },
        ],
        mediaCapabilities: { vision: true },
        model: 'gpt-4',
        provider: 'openai',
        reasoningConfig: { reasoningEffort: 'low' },
      },
      model: 'gpt-4',
      provider: 'openai',
      topicId: undefined,
    } as RuntimeExecutorContext['modelRuntimeConfig'],
    topicId: 'tpc_1',
  });

  it('reads no model source on a step and keeps the effort the run started with', async () => {
    // What the user changed after the run started — none of it may be read.
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });
    findTopicByIdMock.mockResolvedValue(topicReasoningConfig());

    const hints = await resolveServerCallLlmContextHints({
      ctx: frozenCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(hints.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });
    expect(hints.modelDisplayName).toBe('GPT-4 (frozen)');
    expect(hints.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(true);
    expect(loadModelsMock).not.toHaveBeenCalled();
    expect(findByIdAndProviderMock).not.toHaveBeenCalled();
    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
    expect(findTopicByIdMock).not.toHaveBeenCalled();
  });

  it('resolves a step exactly as the live sources would have', async () => {
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'high' });
    findByIdAndProviderMock.mockResolvedValue({
      abilities: { vision: true },
      displayName: 'My GPT-4',
      settings: { reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high'] } },
    });
    const ctx = createCtx();
    const args = {
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
      world: { agent: { chatConfig: {} } },
    };

    const live = await resolveServerCallLlmContextHints({ ...args, ctx });
    // Non-trivial to compare against: the user's row and reasoning config both
    // reached the payload.
    expect(live.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
    expect(live.modelDisplayName).toBe('My GPT-4');

    // What discovery freezes onto the operation, read through the same server
    // providers the live path used.
    const modelFacts = await readFrozenModelFacts(
      { agent: {}, model: 'gpt-4', provider: 'openai', topicId: ctx.topicId },
      createServerModelParamsProviders({
        builtinModels: await loadModelsMock(),
        serverDB: ctx.serverDB,
        userId: ctx.userId,
      }),
    );
    const frozen = await resolveServerCallLlmContextHints({
      ...args,
      ctx: { ...ctx, modelRuntimeConfig: { modelFacts, model: 'gpt-4', provider: 'openai' } },
    });

    expect(frozen.resolvedExtendParams).toEqual(live.resolvedExtendParams);
    expect(frozen.modelDisplayName).toBe(live.modelDisplayName);
    expect(frozen.modelKnowledgeCutoff).toBe(live.modelKnowledgeCutoff);
    expect(frozen.preserveThinkingForPayload).toBe(live.preserveThinkingForPayload);
    expect(frozen.shouldReplayAssistantReasoning).toBe(live.shouldReplayAssistantReasoning);
    expect(frozen.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(
      live.capabilities.isCanUseVision('gpt-4', 'openai'),
    );
  });

  it('keeps the model cache lifetime on retries and picks up edits on a new run', async () => {
    const ctx = createCtx();
    const identity = { model: 'global.anthropic.claude-opus-4-6-v1', provider: 'bedrock' };
    findByIdAndProviderMock.mockResolvedValue({ settings: { contextCachingTTL: '1h' } });
    const modelFacts = await readFrozenModelFacts(
      { ...identity, agent: {} },
      createServerModelParamsProviders({
        builtinModels: [],
        serverDB: ctx.serverDB,
        userId: ctx.userId,
      }),
    );

    findByIdAndProviderMock.mockResolvedValue({ settings: { contextCachingTTL: '5m' } });
    const frozen = await resolveServerCallLlmContextHints({
      ...identity,
      ctx: { ...ctx, modelRuntimeConfig: { ...identity, modelFacts } },
      llmPayload,
    });
    expect(frozen.resolvedExtendParams).toEqual({ contextCachingTTL: '1h' });
    expect(findByIdAndProviderMock).toHaveBeenCalledTimes(1);

    const live = await resolveServerCallLlmContextHints({ ...identity, ctx, llmPayload });
    expect(live.resolvedExtendParams).toEqual({ contextCachingTTL: '5m' });
  });

  it('freezes the user-configured deployment alias over the bundled card', async () => {
    // Codex P1 (4256356269): the settings flow persists a user alias in
    // ai_models.config.deploymentName; the server sourcing path must carry it
    // into the frozen facts, or the transport injects the bundled alias and
    // calls 404 wherever only the user's endpoint exists.
    loadModelsMock.mockResolvedValue([
      {
        abilities: {},
        config: { deploymentName: 'deepseek-v4-pro-ga-260813' },
        displayName: 'DeepSeek V4 Pro 0813',
        id: 'deepseek-v4-pro-ga',
        providerId: 'volcengine',
      },
    ]);
    findByIdAndProviderMock.mockResolvedValue({
      config: { deploymentName: 'prod-endpoint' },
      displayName: 'DeepSeek V4 Pro 0813',
    });

    const ctx = createCtx();
    const modelFacts = await readFrozenModelFacts(
      { agent: {}, model: 'deepseek-v4-pro-ga', provider: 'volcengine', topicId: ctx.topicId },
      createServerModelParamsProviders({
        builtinModels: await loadModelsMock(),
        serverDB: ctx.serverDB,
        userId: ctx.userId,
      }),
    );

    expect(modelFacts.cards.find((card) => card.providerId === 'volcengine')?.deploymentName).toBe(
      'prod-endpoint',
    );
    expect(modelFacts.userModelRow?.deploymentName).toBe('prod-endpoint');
  });

  it('resolves live for an attempt on another model', async () => {
    await resolveServerCallLlmContextHints({
      ctx: frozenCtx(),
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4o-mini',
      provider: 'openai',
    });

    expect(loadModelsMock).toHaveBeenCalled();
  });

  it('resolves live for an operation created before the snapshot existed', async () => {
    await resolveServerCallLlmContextHints({
      ctx: {
        ...createCtx(),
        modelRuntimeConfig: { model: 'gpt-4', provider: 'openai' },
      },
      world: { agent: { chatConfig: {} } },
      llmPayload,
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(loadModelsMock).toHaveBeenCalled();
  });
});

describe('resolveServerCallLlmContextHints - remapped execution model', () => {
  it('resolves replay policy and default reasoning effort from the concrete execution model while keeping requested identity', async () => {
    loadModelsMock.mockResolvedValue([
      {
        abilities: { functionCall: true, vision: true },
        displayName: 'Virtual Router',
        id: 'virtual-model',
        providerId: 'lobehub',
      },
      {
        abilities: { functionCall: true, reasoning: true, vision: true },
        displayName: 'DeepSeek V4 Flash',
        id: 'deepseek-v4-flash',
        providerId: 'lobehub',
        settings: {
          reasoningEffort: {
            controlsThinking: true,
            default: 'high',
            levels: ['none', 'low', 'high', 'max'],
          },
        },
      },
    ]);
    // Regression: a virtual model resolved only in the transport hook used to lose
    // assistant reasoning on multi-step tool loops and skip the target model's default effort.
    resolveExecutionModelIdMock.mockResolvedValue('deepseek-v4-flash');
    getModelReasoningConfigMock.mockResolvedValue({ reasoningEffort: 'none' });

    const messages = [
      { content: 'Check the file', id: 'u1', role: 'user' },
      {
        content: '',
        id: 'a1',
        reasoning: { content: 'Inspecting workspace before calling tool' },
        role: 'assistant',
        tools: [{ apiName: 'readFile', arguments: '{}', id: 'tc1', identifier: 'fs' }],
      },
      { content: 'file body', id: 't1', role: 'tool', tool_call_id: 'tc1' },
    ] as unknown as UIChatMessage[];

    const hints = await resolveServerCallLlmContextHints({
      ctx: {
        ...createCtx(),
        modelRuntimeConfig: {
          model: 'virtual-model',
          modelFacts: {
            cards: [
              {
                displayName: 'Virtual Router',
                id: 'virtual-model',
                providerId: 'lobehub',
              },
            ],
            model: 'virtual-model',
            provider: 'lobehub',
          },
          provider: 'lobehub',
        },
      },
      llmPayload: { messages } as unknown as CallLLMPayload,
      model: 'virtual-model',
      provider: 'lobehub',
      topicId: 'topic-1',
      trigger: 'chat',
      world: { agent: { chatConfig: {} } },
    });

    expect(hints.executionModel).toBe('deepseek-v4-flash');
    expect(hints.shouldReplayAssistantReasoning).toBe(true);
    expect(hints.preserveThinkingForPayload).toBe(true);
    expect(hints.messagesForContext[1].reasoning).toEqual({
      content: 'Inspecting workspace before calling tool',
    });
    expect(hints.resolvedExtendParams).toEqual({
      reasoning_effort: 'high',
      thinking: { type: 'enabled' },
    });
    // Keep requested model metadata so system prompt identity does not expose the concrete target.
    expect(hints.modelDisplayName).toBe('Virtual Router');
    expect(hints.modelKnowledgeCutoff).toBeUndefined();
    expect(hints.capabilities.isCanUseVision('virtual-model', 'lobehub')).toBe(true);
    expect(hints.capabilities.isCanUseFC('virtual-model', 'lobehub')).toBe(true);
    // Unrelated per-model user overrides for the hidden target must not be queried or applied.
    expect(getModelReasoningConfigMock).not.toHaveBeenCalled();
  });

  it('passes only the visible history window to execution model resolution when historyCount is enabled', async () => {
    const messages = [
      {
        content: 'Old trimmed image message',
        id: 'u-old',
        imageList: [{ alt: 'old.png', id: 'img-old', url: 'https://example.com/old.png' }],
        role: 'user',
      },
      { content: 'Old reply', id: 'a-old', role: 'assistant' },
      { content: 'Current question', id: 'u-now', role: 'user' },
    ] as unknown as UIChatMessage[];

    await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload: { messages } as unknown as CallLLMPayload,
      model: 'gpt-4',
      provider: 'openai',
      world: { agent: { chatConfig: { enableHistoryCount: true, historyCount: 1 } } },
    });

    expect(resolveExecutionModelIdMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({ id: 'a-old' }),
          expect.objectContaining({ id: 'u-now' }),
        ],
      }),
    );
  });

  it('preserves user custom displayName and canonical card fallback for a remapped model', async () => {
    loadModelsMock.mockResolvedValue([
      {
        abilities: { functionCall: true },
        displayName: 'Canonical Alias',
        id: 'alias-model',
        knowledgeCutoff: '2026-03',
        providerId: 'openai',
      },
      {
        abilities: { functionCall: true, reasoning: true },
        displayName: 'DeepSeek V4 Flash',
        id: 'deepseek-v4-flash',
        providerId: 'lobehub',
        settings: {
          reasoningEffort: {
            controlsThinking: true,
            default: 'high',
            levels: ['none', 'low', 'high', 'max'],
          },
        },
      },
    ]);
    resolveExecutionModelIdMock.mockResolvedValue('deepseek-v4-flash');
    findByIdAndProviderMock.mockResolvedValue({ displayName: 'My Custom Alias' });

    const hints = await resolveServerCallLlmContextHints({
      ctx: createCtx(),
      llmPayload,
      model: 'alias-model',
      provider: 'lobehub',
      world: { agent: { chatConfig: {} } },
    });

    expect(hints.modelDisplayName).toBe('My Custom Alias');
    expect(hints.modelKnowledgeCutoff).toBe('2026-03');
  });

  it('loads builtin models for requested identity when frozen snapshot matched executionModel instead of requested model', async () => {
    loadModelsMock.mockResolvedValue([
      {
        abilities: { functionCall: true },
        displayName: 'Alias Card',
        id: 'alias-model',
        providerId: 'lobehub',
      },
    ]);
    resolveExecutionModelIdMock.mockResolvedValue('deepseek-v4-flash');

    const hints = await resolveServerCallLlmContextHints({
      ctx: {
        ...createCtx(),
        modelRuntimeConfig: {
          model: 'deepseek-v4-flash',
          modelFacts: {
            cards: [
              {
                displayName: 'DeepSeek V4 Flash',
                id: 'deepseek-v4-flash',
                providerId: 'lobehub',
                reasoningEffort: {
                  controlsThinking: true,
                  default: 'high',
                  levels: ['none', 'low', 'high', 'max'],
                },
              },
            ],
            model: 'deepseek-v4-flash',
            provider: 'lobehub',
          },
          provider: 'lobehub',
        },
      },
      llmPayload,
      model: 'alias-model',
      provider: 'lobehub',
      world: { agent: { chatConfig: {} } },
    });

    expect(hints.executionModel).toBe('deepseek-v4-flash');
    expect(hints.modelDisplayName).toBe('Alias Card');
    expect(hints.shouldReplayAssistantReasoning).toBe(true);
  });

  it('falls back to the requested model when execution model resolution fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    resolveExecutionModelIdMock.mockRejectedValue(new Error('route lookup down'));

    try {
      const hints = await resolveServerCallLlmContextHints({
        ctx: createCtx(),
        llmPayload,
        model: 'gpt-4',
        provider: 'openai',
        world: { agent: { chatConfig: {} } },
      });

      expect(hints.executionModel).toBeUndefined();
      expect(hints.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
