// @vitest-environment node
import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runWithLlmRelayRequest } from '@/server/modules/AgentRuntime/llmRelay/requestScope';
import * as ModelRuntimeModule from '@/server/modules/ModelRuntime';

import { AiGenerationService } from './index';

const resolveProviderRelay = vi.hoisted(() => vi.fn());
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay,
}));
// A deployment that can relay (Agent Gateway + Redis); one that cannot keeps
// calling the provider from the server.
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => ({}) }));
// The model-parameter lookups: no model card, and the user's own model row or
// per-model reasoning config as each test sets them.
const modelParams = vi.hoisted(() => ({
  reasoningConfig: undefined as Record<string, unknown> | undefined,
  userModelRow: undefined as Record<string, unknown> | undefined,
}));
vi.mock('@/business/client/model-bank/loadModels', () => ({ loadModels: async () => [] }));
vi.mock('@/server/modules/Mecha/ModelParams/providers', () => ({
  createServerModelParamsProviders: () => ({
    getModelReasoningConfig: async () => modelParams.reasoningConfig,
    getUserModelRow: async () => modelParams.userModelRow,
    listModelCards: () => [],
  }),
}));
vi.mock('@/server/modules/AgentRuntime/factory', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStreamEventManager: () => ({ openLlmRelayChannel: vi.fn(), sendLlmExecute: vi.fn() }),
}));

describe('AiGenerationService.generateObject', () => {
  const generateObject = vi.fn();
  const initSpy = vi.spyOn(ModelRuntimeModule, 'initModelRuntimeFromDB');

  beforeEach(() => {
    generateObject.mockReset();
    initSpy.mockReset();
    initSpy.mockResolvedValue({ generateObject } as any);
  });

  it('initialises the runtime from DB with the caller-supplied provider', async () => {
    generateObject.mockResolvedValue({ ok: true });
    const ai = new AiGenerationService({} as any, 'user-1');
    await ai.generateObject(
      {
        messages: [{ content: 'hi', role: 'user' }],
        model: 'gpt-4o',
        provider: 'openai',
      },
      { metadata: { trigger: RequestTrigger.Chat } },
    );
    expect(initSpy).toHaveBeenCalledWith({}, 'user-1', 'openai', undefined);
  });

  it('forwards messages / model / schema / tools / thinking / effort verbatim to the runtime', async () => {
    generateObject.mockResolvedValue({ name: 'Atlas' });
    const schema = {
      name: 'Person',
      schema: {
        properties: { name: { type: 'string' } },
        required: ['name'],
        type: 'object' as const,
      },
    };

    const ai = new AiGenerationService({} as any, 'user-1');
    await ai.generateObject(
      {
        messages: [{ content: 'pick a name', role: 'user' }],
        model: 'gpt-4o',
        provider: 'openai',
        reasoning_effort: 'low',
        schema,
        thinking: { type: 'disabled' },
      },
      { metadata: { trigger: RequestTrigger.Chat } },
    );

    const [payload] = generateObject.mock.calls[0];
    expect(payload).toEqual({
      messages: [{ content: 'pick a name', role: 'user' }],
      model: 'gpt-4o',
      reasoning_effort: 'low',
      schema,
      thinking: { type: 'disabled' },
      tools: undefined,
    });
  });

  it('forwards both options.metadata and options.tracing through to ModelRuntime.generateObject', async () => {
    generateObject.mockResolvedValue({});
    const ai = new AiGenerationService({} as any, 'user-1');
    await ai.generateObject(
      {
        messages: [],
        model: 'gpt-4o',
        provider: 'openai',
      },
      {
        metadata: { trigger: RequestTrigger.Chat },
        tracing: {
          promptVersion: 'v1.0',
          scenario: 'input_completion',
        },
      },
    );
    const [, options] = generateObject.mock.calls[0];
    expect(options).toMatchObject({
      metadata: { trigger: RequestTrigger.Chat },
      tracing: {
        promptVersion: 'v1.0',
        scenario: 'input_completion',
      },
    });
  });

  it('hands the caller its usage callback, so the caller learns what the call used', async () => {
    generateObject.mockResolvedValue({});
    const onUsage = vi.fn();
    const ai = new AiGenerationService({} as any, 'user-1');
    await ai.generateObject(
      { messages: [], model: 'gpt-4o', provider: 'openai' },
      { metadata: { trigger: RequestTrigger.Chat }, onUsage },
    );
    const [, options] = generateObject.mock.calls[0];
    expect(options.onUsage).toBe(onUsage);
  });

  it('returns the runtime result with the typed cast applied', async () => {
    generateObject.mockResolvedValue({ completion: 'hello world' });
    const ai = new AiGenerationService({} as any, 'user-1');
    const result = await ai.generateObject<{ completion: string }>(
      { messages: [], model: 'gpt-4o', provider: 'openai' },
      { metadata: { trigger: RequestTrigger.Chat } },
    );
    expect(result.completion).toBe('hello world');
  });
});

describe('AiGenerationService.generateObject reasoning defaults', () => {
  const generateObject = vi.fn();
  const initSpy = vi.spyOn(ModelRuntimeModule, 'initModelRuntimeFromDB');

  beforeEach(() => {
    generateObject.mockReset();
    generateObject.mockResolvedValue({ completion: 'ok' });
    initSpy.mockReset();
    initSpy.mockResolvedValue({ generateObject } as any);
    modelParams.reasoningConfig = undefined;
    modelParams.userModelRow = undefined;
  });

  const generate = (input: Record<string, unknown> = {}) =>
    new AiGenerationService({} as any, 'user-1').generateObject(
      {
        messages: [{ content: 'complete this', role: 'user' }],
        model: 'qwen-local',
        provider: 'my-openai-compatible',
        ...input,
      },
      { metadata: { trigger: RequestTrigger.Chat } },
    );

  // Input completion and the other system agents send no reasoning fields of
  // their own; a model set to think at `none` must not think there either.
  it("sends the model's default effort when the caller names none", async () => {
    modelParams.userModelRow = { reasoningEffort: { default: 'none', levels: ['none', 'low'] } };
    await generate();
    expect(generateObject.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'none' });
  });

  it("sends the user's per-model effort over the model's default", async () => {
    modelParams.userModelRow = { reasoningEffort: { default: 'none', levels: ['none', 'low'] } };
    modelParams.reasoningConfig = { reasoningEffort: 'low' };
    await generate();
    expect(generateObject.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'low' });
  });

  it('keeps the effort and thinking the caller set', async () => {
    modelParams.userModelRow = { reasoningEffort: { default: 'none', levels: ['none', 'low'] } };
    await generate({ reasoning_effort: 'low' });
    expect(generateObject.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'low' });
    expect(generateObject.mock.calls[0][0].thinking).toBeUndefined();
  });

  it('sends no reasoning fields for a model without reasoning controls', async () => {
    await generate();
    const [payload] = generateObject.mock.calls[0];
    expect(payload.reasoning_effort).toBeUndefined();
    expect(payload.thinking).toBeUndefined();
  });
});

describe('AiGenerationService.generateObject with a device-only provider', () => {
  const initSpy = vi.spyOn(ModelRuntimeModule, 'initModelRuntimeFromDB');

  beforeEach(() => {
    initSpy.mockReset();
    resolveProviderRelay.mockReset();
    resolveProviderRelay.mockResolvedValue({ runtimeProvider: 'ollama' });
  });

  const generate = () =>
    new AiGenerationService({} as any, 'user-1').generateObject(
      { messages: [{ content: 'hi', role: 'user' }], model: 'qwen3:1.7b', provider: 'ollama' },
      { metadata: { trigger: RequestTrigger.TopicSummary } },
    );

  // Topic auto summary, task lifecycle, verify: a workflow or a hook with no
  // browser tab. The server cannot reach the user's local model, so it must
  // not try — it fails at once, before any provider call.
  it('fails at once with no_executor in background work (no browser tab)', async () => {
    await expect(generate()).rejects.toMatchObject({
      error: { context: 'no_client_request', reason: 'no_executor' },
      errorType: 'ClientLlmExecutorUnavailable',
    });
    expect(initSpy).not.toHaveBeenCalled();
  });

  it('never relays to a request that named a channel the user does not own', async () => {
    await expect(
      runWithLlmRelayRequest(
        { channel: 'llmcall:someone-else:0b7c1d2e-aaaa', clientId: 'tab-1' },
        'user-1',
        generate,
      ),
    ).rejects.toMatchObject({ error: { reason: 'no_executor' } });
  });
});

describe('AiGenerationService.decide', () => {
  const decide = vi.fn();
  const initSpy = vi.spyOn(ModelRuntimeModule, 'initModelRuntimeFromDB');

  beforeEach(() => {
    decide.mockReset();
    initSpy.mockReset();
    resolveProviderRelay.mockReset();
    initSpy.mockResolvedValue({ decide } as any);
  });

  it('calls the decision model from the server, never through the device relay', async () => {
    const response = { answers: { ok: { probability: 0.9, type: 'boolean' } }, model: 'jev' };
    decide.mockResolvedValue(response);
    const questions = { ok: { instructions: 'Is it ok?', type: 'boolean' as const } };

    const ai = new AiGenerationService({} as any, 'user-1', 'ws-1');
    const result = await ai.decide(
      { model: 'jev-1.14.0', provider: 'lobehub', questions, state: 'state' },
      { metadata: { trigger: RequestTrigger.Cli }, tracing: { scenario: 'replay' } },
    );

    expect(resolveProviderRelay).not.toHaveBeenCalled();
    expect(initSpy).toHaveBeenCalledWith({}, 'user-1', 'lobehub', 'ws-1');
    expect(decide).toHaveBeenCalledWith(
      { model: 'jev-1.14.0', questions, state: 'state' },
      {
        metadata: { trigger: RequestTrigger.Cli },
        signal: undefined,
        tracing: { scenario: 'replay' },
      },
    );
    expect(result).toBe(response);
  });
});

describe('AiGenerationService.generateText', () => {
  const chat = vi.fn();
  const initSpy = vi.spyOn(ModelRuntimeModule, 'initModelRuntimeFromDB');

  /** A runtime whose stream calls the given callbacks once it is drained. */
  const streamWith = (emit: (callback: any) => void) =>
    chat.mockImplementation(
      async (_payload: unknown, options: { callback: any }) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: "x"\n\n'));
              emit(options.callback);
              controller.close();
            },
          }),
        ),
    );

  beforeEach(() => {
    chat.mockReset();
    initSpy.mockReset();
    initSpy.mockResolvedValue({ chat } as any);
  });

  it('streams one completion and returns the text with reasoning kept apart', async () => {
    streamWith((callback) =>
      callback.onFinal({
        finishReason: 'stop',
        text: 'Pegboard',
        thinking: 'One word is enough.',
        usage: { totalTokens: 9 },
      }),
    );

    const ai = new AiGenerationService({} as any, 'user-1', 'ws-1');
    const result = await ai.generateText(
      {
        maxTokens: 20,
        messages: [{ content: 'one word?', role: 'user' }],
        model: 'deepseek-flash',
        provider: 'lobehub',
        temperature: 0,
      },
      { metadata: { trigger: RequestTrigger.Api } },
    );

    expect(initSpy).toHaveBeenCalledWith({}, 'user-1', 'lobehub', 'ws-1');
    expect(chat.mock.calls[0][0]).toEqual({
      max_tokens: 20,
      messages: [{ content: 'one word?', role: 'user' }],
      model: 'deepseek-flash',
      stream: true,
      temperature: 0,
    });
    expect(chat.mock.calls[0][1].metadata).toEqual({ trigger: RequestTrigger.Api });
    expect(result).toEqual({
      finishReason: 'stop',
      reasoning: 'One word is enough.',
      text: 'Pegboard',
      usage: { totalTokens: 9 },
    });
  });

  it('throws the stream error instead of returning partial text', async () => {
    const failure = { errorType: 'ProviderBizError' };
    streamWith((callback) => {
      callback.onError(failure);
      callback.onFinal({ text: 'partial' });
    });

    const ai = new AiGenerationService({} as any, 'user-1');
    await expect(
      ai.generateText(
        { messages: [{ content: 'hi', role: 'user' }], model: 'm', provider: 'p' },
        { metadata: { trigger: RequestTrigger.Api } },
      ),
    ).rejects.toBe(failure);
  });
});
