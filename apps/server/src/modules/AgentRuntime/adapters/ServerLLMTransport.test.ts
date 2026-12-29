// @vitest-environment node
import type { LLMAttemptInput } from '@lobechat/agent-runtime';
import { ModelRuntime } from '@lobechat/model-runtime';
import { tracer as agentRuntimeTracer } from '@lobechat/observability-otel/modules/agent-runtime';
import { RequestTrigger } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
  resolveServerModel,
} from '@/server/modules/ModelRuntime';
import { runWithInvocationDeadline } from '@/server/utils/invocationDeadline';

import type { RuntimeExecutorContext } from '../context';
import { ServerLLMTransport } from './ServerLLMTransport';

// Hoisted so every `new AiModelModel(...)` inside the transport shares one
// controllable row lookup; per-test resets keep implementations from leaking
// across tests the way `mockImplementation` on the constructor would.
const findByIdAndProviderMock = vi.hoisted(() => vi.fn());
const getAiProviderByIdMock = vi.hoisted(() => vi.fn());

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
  resolveServerModel: vi.fn(),
}));

vi.mock('@/database/models/aiModel', () => ({
  AiModelModel: class {
    findByIdAndProvider = findByIdAndProviderMock;
  },
}));

vi.mock('@/database/models/aiProvider', () => ({
  AiProviderModel: class {
    getAiProviderById = getAiProviderByIdMock;
  },
}));

const resolveModelFallbackMock = vi.hoisted(() => vi.fn());

vi.mock('@/business/server/resolveModelFallback', () => ({
  resolveModelFallback: resolveModelFallbackMock,
}));

vi.mock('../llmRelay/resolveLlmExecutionSite', () => ({
  resolveLlmExecutionSite: vi.fn(async () => ({ site: 'server' })),
}));

describe('ServerLLMTransport.stream · conversation affinity', () => {
  it('retains the conversation ID across compression requests and runtime recreation', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    for (const topicId of ['topic-1', 'topic-1', 'topic-2']) {
      const ctx = { topicId, userId: 'user-1' } as RuntimeExecutorContext;
      await new ServerLLMTransport(ctx).stream({
        messages: [],
        model: 'glm-5',
        provider: 'opencodecodingplan',
      });
    }

    expect(chat).toHaveBeenCalledTimes(3);
    expect(chat.mock.calls.map(([, options]) => options.metadata.topicId)).toEqual([
      'topic-1',
      'topic-1',
      'topic-2',
    ]);
  });

  it('tags compression requests with the context compression trigger', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const ctx = { topicId: 'topic-1', userId: 'user-1' } as RuntimeExecutorContext;
    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'glm-5',
      provider: 'opencodecodingplan',
    });

    expect(chat.mock.calls[0][1].metadata.trigger).toBe(RequestTrigger.ContextCompression);
  });

  it("bills a run's compression to its root agent, and a share visitor's to the share", async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    const compress = (ctx: Partial<RuntimeExecutorContext>) =>
      new ServerLLMTransport({
        topicId: 'topic-1',
        userId: 'user-1',
        ...ctx,
      } as RuntimeExecutorContext).stream({
        messages: [],
        model: 'glm-5',
        provider: 'opencodecodingplan',
      });

    await compress({ billingAgentId: 'agt_public' });
    await compress({
      agentShareVisitor: {
        agentId: 'agt_shared',
        shareId: 'shr_1',
        visitorUserId: 'visitor-1',
      } as any,
      billingAgentId: 'agt_shared',
    });

    expect(chat.mock.calls[0][1].metadata).toMatchObject({
      billingAgentId: 'agt_public',
      trigger: RequestTrigger.ContextCompression,
    });
    expect(chat.mock.calls[1][1].metadata).toMatchObject({
      agentShare: { agentId: 'agt_shared', shareId: 'shr_1', visitorUserId: 'visitor-1' },
      trigger: RequestTrigger.AgentShare,
    });
    expect(chat.mock.calls[1][1].metadata).not.toHaveProperty('billingAgentId');
  });

  it.each([null, 'visitor-team'])(
    'uses the frozen visitor account and no personal provider record for compression (%s)',
    async (workspaceId) => {
      vi.clearAllMocks();
      const chat = vi.fn(async () => new Response(''));
      vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
      const ids = { agentId: 'shared', shareId: 'link', visitorUserId: 'visitor' };
      const transport = new ServerLLMTransport({
        agentShareVisitor: {
          ...ids,
          skillGrants: ['private'],
          visitorScope: { provider: 'hosted', workspaceId },
        },
        billingAgentId: 'owner-agent',
        topicId: 'topic',
        userId: 'owner',
        workspaceId: 'owner-team',
      } as RuntimeExecutorContext);
      await transport.stream({ messages: [], model: 'model', provider: 'hosted' });
      expect(initModelRuntimeFromDB).toHaveBeenCalledWith(
        undefined,
        'visitor',
        'hosted',
        workspaceId ?? undefined,
        expect.any(Function),
      );
      const loader = vi.mocked(initModelRuntimeFromDB).mock.calls[0][4];
      expect(await loader!()).toBeUndefined();
      expect(getAiProviderByIdMock).not.toHaveBeenCalled();
      expect(chat).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          metadata: {
            topicId: 'topic',
            trigger: RequestTrigger.AgentShare,
            visitorShare: { ...ids, workspaceId },
          },
        }),
      );
      await expect(
        transport.stream({ messages: [], model: 'model', provider: 'another' }),
      ).rejects.toThrow('Unsupported share provider');
      expect(initModelRuntimeFromDB).toHaveBeenCalledTimes(1);
    },
  );
});

describe('ServerLLMTransport.stream · deployment name', () => {
  // Codex P1 (4255361517): clear the module-level `resolveServerModel` mock
  // before each test instead of relying on Vitest's default `clearMocks`
  // behavior, so the zero-call assertion below cannot inherit residual calls
  // from the live-resolution and rejection tests above.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('carries the frozen card deployment name for a compression model equal to the run model', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const ctx = {
      loadAgentState: vi.fn(async () => ({
        modelRuntimeConfig: {
          model: 'deepseek-v4-pro-ga',
          modelFacts: {
            cards: [
              {
                deploymentName: 'deepseek-v4-pro-ga-260813',
                id: 'deepseek-v4-pro-ga',
                providerId: 'volcengine',
              },
            ],
            model: 'deepseek-v4-pro-ga',
            provider: 'volcengine',
          },
          provider: 'volcengine',
        },
      })),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    expect(chat.mock.calls[0][0].deploymentName).toBe('deepseek-v4-pro-ga-260813');
  });

  it('resolves the deployment catalog live for a compression model outside the frozen cards', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'deepseek-v4-pro-ga-260813',
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    const ctx = {
      loadAgentState: vi.fn(async () => ({
        modelRuntimeConfig: {
          cards: [],
          model: 'other-model',
          modelFacts: { cards: [], model: 'other-model', provider: 'volcengine' },
          provider: 'volcengine',
        },
      })),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    expect(resolveServerModel).toHaveBeenCalledWith('volcengine', 'deepseek-v4-pro-ga');
    expect(chat.mock.calls[0][0].deploymentName).toBe('deepseek-v4-pro-ga-260813');
  });

  it('keeps the bare model id when the deployment catalog cannot resolve it', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockRejectedValue(
      new Error('The selected server model is not available'),
    );

    const ctx = {
      loadAgentState: vi.fn(async () => undefined),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'some-unknown-model',
      provider: 'volcengine',
    });

    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
  });

  it('does not touch deploymentName for providers outside the deployment catalog', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const ctx = {
      loadAgentState: vi.fn(async () => undefined),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
  });

  it('strips the frozen card deployment name for a non-consuming provider (qwen)', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const ctx = {
      loadAgentState: vi.fn(async () => ({
        modelRuntimeConfig: {
          model: 'qwen3-vl-flash',
          modelFacts: {
            cards: [
              {
                deploymentName: 'qwen3-vl-flash-prod',
                id: 'qwen3-vl-flash',
                providerId: 'qwen',
              },
            ],
            model: 'qwen3-vl-flash',
            provider: 'qwen',
          },
          provider: 'qwen',
        },
      })),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'qwen3-vl-flash',
      provider: 'qwen',
    });

    // The qwen adapter leaves the field in `...rest` and the OpenAI-compatible
    // factory forwards unknown payload fields upstream — the internal mapping
    // must never reach the wire for providers that don't consume it.
    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
    // ...and the live deployment catalog is not even consulted.
    expect(resolveServerModel).not.toHaveBeenCalled();
  });

  it('freezes the absence of an alias when the frozen card has no deploymentName', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'bundled-azure-endpoint',
      model: 'my-custom-model',
      provider: 'azure',
    });

    const ctx = {
      loadAgentState: vi.fn(async () => ({
        modelRuntimeConfig: {
          model: 'my-custom-model',
          modelFacts: {
            cards: [{ id: 'my-custom-model', providerId: 'azure' }],
            model: 'my-custom-model',
            provider: 'azure',
          },
          provider: 'azure',
        },
      })),
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'my-custom-model',
      provider: 'azure',
    });

    // Codex P2 (4259967307): the snapshot is authoritative — a matching card
    // without an alias freezes that absence, so the catalog (possibly changed
    // since the snapshot) is never consulted and the payload keeps the bare id.
    expect(resolveServerModel).not.toHaveBeenCalled();
    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
  });

  it('prefers the user-configured alias over the deployment catalog for a custom model', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    findByIdAndProviderMock.mockResolvedValue({
      config: { deploymentName: 'my-custom-azure-endpoint' },
      id: 'my-custom-model',
    });
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'bundled-azure-endpoint',
      model: 'my-custom-model',
      provider: 'azure',
    });

    const ctx = {
      loadAgentState: vi.fn(async () => undefined),
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'my-custom-model',
      provider: 'azure',
    });

    // The catalog is never consulted — the user row alone names the endpoint.
    expect(resolveServerModel).not.toHaveBeenCalled();
    expect(chat.mock.calls[0][0].deploymentName).toBe('my-custom-azure-endpoint');
  });

  it('falls back to the deployment catalog when the user row has no alias', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    findByIdAndProviderMock.mockResolvedValue(null);
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'bundled-azure-endpoint',
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    const ctx = {
      loadAgentState: vi.fn(async () => undefined),
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;

    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    expect(resolveServerModel).toHaveBeenCalledWith('volcengine', 'deepseek-v4-pro-ga');
    expect(chat.mock.calls[0][0].deploymentName).toBe('bundled-azure-endpoint');
  });
});

describe('ServerLLMTransport.runAttempt · deployment name without frozen model facts', () => {
  // Codex P1 (4257694112): operations without a `modelFacts` snapshot —
  // agent-signal memory actions, persisted operations predating `modelFacts` —
  // must still resolve the deployment alias live, or deployment-catalog
  // providers keep receiving a logical id they 404 on.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createAttemptCtx = () =>
    ({
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    }) as unknown as RuntimeExecutorContext;

  const createAttemptInput = (state: Record<string, unknown>): LLMAttemptInput =>
    ({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context: {
        messages: [{ content: 'Question', role: 'user' }],
        modelParameters: {},
        replayAssistantReasoning: false,
        resolvedTools: {
          enabledToolIds: [],
          executorMap: {},
          manifestMap: {},
          promptManifestMap: {},
          sourceMap: {},
          tools: [],
        },
      } as unknown as LLMAttemptInput['context'],
      events: [],
      maxAttempts: 6,
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
      state,
    }) as unknown as LLMAttemptInput;

  it('resolves the deployment catalog live when the operation has no modelFacts', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'deepseek-v4-pro-ga-260813',
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput({}));

    expect(resolveServerModel).toHaveBeenCalledWith('volcengine', 'deepseek-v4-pro-ga');
    expect(chat.mock.calls[0][0].deploymentName).toBe('deepseek-v4-pro-ga-260813');
  });

  it('shares one live resolution across attempts instead of paying one per attempt', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'deepseek-v4-pro-ga-260813',
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput({}));
    await transport.runAttempt(createAttemptInput({}));

    expect(resolveServerModel).toHaveBeenCalledTimes(1);
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('keeps the bare model id when the live catalog cannot resolve the model', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockRejectedValue(
      new Error('The selected server model is not available'),
    );

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput({}));

    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
  });

  it('resolves the user-configured alias live when the operation has no modelFacts', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    findByIdAndProviderMock.mockResolvedValue({
      config: { deploymentName: 'my-custom-azure-endpoint' },
      id: 'my-custom-model',
    });

    const input = createAttemptInput({}) as any;
    input.model = 'my-custom-model';
    input.provider = 'azure';

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(input);

    expect(chat.mock.calls[0][0].deploymentName).toBe('my-custom-azure-endpoint');
  });

  it('freezes the absence of an alias on the attempt path too', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({
      deploymentName: 'deepseek-v4-pro-ga-260813',
      model: 'deepseek-v4-pro-ga',
      provider: 'volcengine',
    });

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(
      createAttemptInput({
        modelRuntimeConfig: {
          model: 'deepseek-v4-pro-ga',
          modelFacts: {
            cards: [{ id: 'deepseek-v4-pro-ga', providerId: 'volcengine' }],
            model: 'deepseek-v4-pro-ga',
            provider: 'volcengine',
          },
          provider: 'volcengine',
        },
      }),
    );

    // Codex P2 (4259967307): same contract as `stream()` — a matching frozen
    // card without an alias freezes the absence, the live catalog is not
    // consulted, and the attempt payload keeps the bare model id.
    expect(resolveServerModel).not.toHaveBeenCalled();
    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
  });

  it('strips the frozen card deployment name for a non-consuming provider (qwen)', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const input = createAttemptInput({
      modelRuntimeConfig: {
        model: 'qwen3-vl-flash',
        modelFacts: {
          cards: [
            {
              deploymentName: 'qwen3-vl-flash-prod',
              id: 'qwen3-vl-flash',
              providerId: 'qwen',
            },
          ],
          model: 'qwen3-vl-flash',
          provider: 'qwen',
        },
        provider: 'qwen',
      },
    }) as any;
    input.model = 'qwen3-vl-flash';
    input.provider = 'qwen';

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(input);

    // Codex P2 (4258586588): the frozen alias sits behind the same provider
    // gate as the live resolution — the qwen adapter forwards unknown payload
    // fields upstream, so the internal mapping must never reach the wire on
    // the attempt path either.
    expect(chat.mock.calls[0][0].deploymentName).toBeUndefined();
    expect(resolveServerModel).not.toHaveBeenCalled();
  });
});

describe('ServerLLMTransport.createTrace · streaming mode', () => {
  it('records the streaming mode the built context resolved, not the operation default', () => {
    const startSpan = vi.spyOn(agentRuntimeTracer, 'startSpan');
    const ctx = { operationId: 'op-1', stepIndex: 0, userId: 'user-1' } as RuntimeExecutorContext;

    new ServerLLMTransport(ctx).createTrace({
      assistantMessageId: 'msg-1',
      context: {
        messages: [],
        modelParameters: { stream: false },
        replayAssistantReasoning: false,
      },
      model: 'gpt-4',
      provider: 'openai',
    });

    expect(startSpan).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        attributes: expect.objectContaining({ 'gen_ai.request.stream': false }),
      }),
    );

    // An explicit operation-level stream is already folded into the context;
    // without any context the operation value still applies.
    new ServerLLMTransport({ ...ctx, stream: false }).createTrace({
      assistantMessageId: 'msg-2',
      model: 'gpt-4',
      provider: 'openai',
    });
    expect(startSpan).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        attributes: expect.objectContaining({ 'gen_ai.request.stream': false }),
      }),
    );
  });
});

describe('ServerLLMTransport · provider Responses API preference', () => {
  // The browser applies `ai_providers.config.enableResponseApi` in
  // `services/chat#getChatCompletion`. A gateway run makes the provider call on the
  // server, which used to drop that field and always land on `/v1/chat/completions`.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createAttemptCtx = () =>
    ({
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    }) as unknown as RuntimeExecutorContext;

  const createAttemptInput = (): LLMAttemptInput =>
    ({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context: {
        messages: [{ content: 'Question', role: 'user' }],
        modelParameters: {},
        replayAssistantReasoning: false,
        resolvedTools: {
          enabledToolIds: [],
          executorMap: {},
          manifestMap: {},
          promptManifestMap: {},
          sourceMap: {},
          tools: [],
        },
      } as unknown as LLMAttemptInput['context'],
      events: [],
      maxAttempts: 6,
      model: 'gpt-4o',
      provider: 'openai',
      state: {},
    }) as unknown as LLMAttemptInput;

  it('forwards the switch onto the attempt payload', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveProviderResponseApiMode).mockResolvedValue('responses');

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput());

    expect(resolveProviderResponseApiMode).toHaveBeenCalledWith(
      {},
      'user-1',
      'openai',
      undefined,
      expect.any(Function),
    );
    expect(chat.mock.calls[0][0].apiMode).toBe('responses');
  });

  it('keeps the model default when the provider has no explicit preference', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveProviderResponseApiMode).mockResolvedValue(undefined);

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput());

    expect(chat.mock.calls[0][0]).not.toHaveProperty('apiMode');
  });

  it('resolves the preference once per provider across attempts', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveProviderResponseApiMode).mockResolvedValue('chatCompletion');

    const transport = new ServerLLMTransport(createAttemptCtx());
    await transport.runAttempt(createAttemptInput());
    await transport.runAttempt(createAttemptInput());

    expect(resolveProviderResponseApiMode).toHaveBeenCalledTimes(1);
    expect(chat.mock.calls.map(([payload]) => payload.apiMode)).toEqual([
      'chatCompletion',
      'chatCompletion',
    ]);
  });

  it('applies the same preference to compression streams', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveProviderResponseApiMode).mockResolvedValue('responses');

    const ctx = { topicId: 'topic-1', userId: 'user-1' } as RuntimeExecutorContext;
    await new ServerLLMTransport(ctx).stream({
      messages: [],
      model: 'gpt-4o',
      provider: 'openai',
    });

    expect(chat.mock.calls[0][0].apiMode).toBe('responses');
  });
});

describe('ServerLLMTransport.runAttempt · step deadline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the partial output when the call is stopped before the invocation is killed', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const chat = vi.fn(async (_payload, options) => {
      await options.callback?.onThinking?.('Long reasoning');
      await options.callback?.onText?.('Partial answer');
      await new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason));
      });
      return new Response('');
    });
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    vi.mocked(resolveServerModel).mockResolvedValue({ model: 'claude-opus', provider: 'lobehub' });

    const transport = new ServerLLMTransport({
      messageModel: { update },
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext);

    const run = runWithInvocationDeadline(Date.now() + 100_000, () =>
      transport.runAttempt({
        assistantMessageId: 'msg-1',
        attempt: 1,
        context: {
          messages: [{ content: 'Question', role: 'user' }],
          modelParameters: {},
          replayAssistantReasoning: false,
          resolvedTools: {
            enabledToolIds: [],
            executorMap: {},
            manifestMap: {},
            promptManifestMap: {},
            sourceMap: {},
            tools: [],
          },
        },
        events: [],
        maxAttempts: 6,
        model: 'claude-opus',
        provider: 'lobehub',
        state: {},
      } as unknown as LLMAttemptInput),
    );
    await vi.advanceTimersByTimeAsync(70_000);
    const execution = await run;

    expect(execution).toMatchObject({ error: { errorType: 'LlmStepTimeout' }, ok: false });
    expect(update).toHaveBeenCalledWith('msg-1', {
      content: 'Partial answer',
      metadata: { interruptedMidStream: true },
      reasoning: { content: 'Long reasoning' },
    });
  });

  it('keeps the thinking and does not retry when it used up the output limit', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const chat = vi.fn(async (_payload, options) => {
      await options.callback?.onThinking?.('Long reasoning');
      await options.callback?.onCompletion?.({
        finishReason: 'max_tokens',
        text: '',
        usage: { totalOutputTokens: 96_000 },
      });
      return new Response('');
    });
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    const transport = new ServerLLMTransport({
      messageModel: { update },
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext);
    const execution = await transport.runAttempt({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context: {
        messages: [{ content: 'Question', role: 'user' }],
        modelParameters: {},
        replayAssistantReasoning: false,
        resolvedTools: {
          enabledToolIds: [],
          executorMap: {},
          manifestMap: {},
          promptManifestMap: {},
          sourceMap: {},
          tools: [],
        },
      },
      events: [],
      maxAttempts: 6,
      model: 'claude-opus',
      provider: 'anthropic',
      state: {},
    } as unknown as LLMAttemptInput);

    expect(execution).toMatchObject({ error: { errorType: 'ModelOutputLimitReached' }, ok: false });
    if (execution.ok) throw new Error('expected a failed attempt');
    expect(transport.retryPolicy.classifyError(execution.error).kind).toBe('stop');
    expect(update).toHaveBeenCalledWith('msg-1', {
      content: '',
      metadata: { interruptedMidStream: true },
      reasoning: { content: 'Long reasoning' },
    });
  });
});

describe('ServerLLMTransport.runAttempt · step output cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createAttemptCtx = () =>
    ({
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    }) as unknown as RuntimeExecutorContext;

  const runWith = async ({
    cards,
    modelParameters = { max_tokens: undefined },
  }: {
    cards: Array<Record<string, unknown>>;
    modelParameters?: Record<string, unknown>;
  }) => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));

    await new ServerLLMTransport(createAttemptCtx()).runAttempt({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context: {
        messages: [{ content: 'Question', role: 'user' }],
        modelParameters,
        replayAssistantReasoning: false,
        resolvedTools: {
          enabledToolIds: [],
          executorMap: {},
          manifestMap: {},
          promptManifestMap: {},
          sourceMap: {},
          tools: [],
        },
      },
      events: [],
      maxAttempts: 6,
      model: 'claude-opus-5-5',
      provider: 'lobehub',
      state: {
        modelRuntimeConfig: {
          model: 'claude-opus-5-5',
          modelFacts: { cards, model: 'claude-opus-5-5', provider: 'lobehub' },
          provider: 'lobehub',
        },
      },
    } as unknown as LLMAttemptInput);

    return chat.mock.calls[0][0];
  };

  it('caps a 128k-output model at 64k when the agent sets no limit', async () => {
    // The agent config carries `max_tokens: undefined` when the limit is off,
    // which must not clear the cap.
    const payload = await runWith({
      cards: [{ id: 'claude-opus-5-5', maxOutput: 128_000, providerId: 'lobehub' }],
    });

    expect(payload.max_tokens).toBe(64_000);
  });

  it('raises the cap at high reasoning effort so thinking leaves room for the answer', async () => {
    const payload = await runWith({
      cards: [
        {
          contextWindowTokens: 1_000_000,
          id: 'claude-opus-5-5',
          maxOutput: 128_000,
          providerId: 'lobehub',
        },
      ],
      modelParameters: { max_tokens: undefined, reasoning_effort: 'max' },
    });

    expect(payload.max_tokens).toBe(96_000);
  });

  it('falls back to the canonical card when the provider card has no window', async () => {
    const payload = await runWith({
      cards: [
        { id: 'claude-opus-5-5', providerId: 'lobehub' },
        { id: 'claude-opus-5-5', maxOutput: 128_000, providerId: 'anthropic' },
      ],
    });

    expect(payload.max_tokens).toBe(64_000);
  });

  it('leaves models with a smaller or unknown window on the provider default', async () => {
    const small = await runWith({
      cards: [{ id: 'claude-opus-5-5', maxOutput: 32_000, providerId: 'lobehub' }],
    });
    const unknown = await runWith({ cards: [] });

    expect(small.max_tokens).toBeUndefined();
    expect(unknown.max_tokens).toBeUndefined();
  });

  it('keeps the limit the user configured', async () => {
    const payload = await runWith({
      cards: [{ id: 'claude-opus-5-5', maxOutput: 128_000, providerId: 'lobehub' }],
      modelParameters: { max_tokens: 100_000 },
    });

    expect(payload.max_tokens).toBe(100_000);
  });
});

describe('ServerLLMTransport · shared provider config read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAiProviderByIdMock.mockReset();
    vi.mocked(initModelRuntimeFromDB).mockReset();
    vi.mocked(resolveProviderResponseApiMode).mockReset().mockResolvedValue(undefined);
  });

  const createAttemptCtx = () =>
    ({
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      userId: 'user-1',
    }) as unknown as RuntimeExecutorContext;

  const createAttemptInput = (): LLMAttemptInput =>
    ({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context: {
        messages: [{ content: 'Question', role: 'user' }],
        modelParameters: {},
        replayAssistantReasoning: false,
        resolvedTools: {
          enabledToolIds: [],
          executorMap: {},
          manifestMap: {},
          promptManifestMap: {},
          sourceMap: {},
          tools: [],
        },
      } as unknown as LLMAttemptInput['context'],
      events: [],
      maxAttempts: 6,
      model: 'gpt-4o',
      provider: 'openai',
      state: {},
    }) as unknown as LLMAttemptInput;

  const shareProviderConfig = () => {
    const row = {
      config: { enableResponseApi: true },
      keyVaults: 'encrypted-key-vaults',
      settings: {},
    };
    getAiProviderByIdMock.mockResolvedValue(row);
    const readers: Array<() => Promise<unknown>> = [];
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async (...args: any[]) => {
      const reader = args[4] as () => Promise<unknown>;
      readers.push(reader);
      await reader();
      return new ModelRuntime({ chat: vi.fn() }) as any;
    });
    vi.mocked(resolveProviderResponseApiMode).mockImplementation(async (...args: any[]) => {
      const reader = args[4] as () => Promise<unknown>;
      readers.push(reader);
      const snapshot = (await reader()) as any;
      return snapshot?.config?.enableResponseApi ? 'responses' : undefined;
    });
    return { readers, row };
  };

  it('reads the provider row once per request across runtime and response api setup', async () => {
    const { readers, row } = shareProviderConfig();
    const transport = new ServerLLMTransport(createAttemptCtx());

    await transport.runAttempt(createAttemptInput());
    await transport.runAttempt(createAttemptInput());

    expect(getAiProviderByIdMock).toHaveBeenCalledTimes(1);
    expect(getAiProviderByIdMock).toHaveBeenCalledWith('openai', expect.any(Function));
    expect(readers).toHaveLength(2);
    await expect(readers[0]()).resolves.toEqual(row);
  });

  it('reads the provider row again for a second request', async () => {
    shareProviderConfig();

    await new ServerLLMTransport(createAttemptCtx()).runAttempt(createAttemptInput());
    await new ServerLLMTransport(createAttemptCtx()).runAttempt(createAttemptInput());

    expect(getAiProviderByIdMock).toHaveBeenCalledTimes(2);
  });

  it('fails the request when the shared provider row read rejects', async () => {
    getAiProviderByIdMock.mockRejectedValue(new Error('db down'));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async (...args: any[]) => {
      await args[4]();
      return new ModelRuntime({ chat: vi.fn() }) as any;
    });

    const transport = new ServerLLMTransport(createAttemptCtx());

    await expect(transport.runAttempt(createAttemptInput())).rejects.toThrow('db down');
  });
});

describe('ServerLLMTransport.streamWithContext · warm-prefix compression', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the attempt request unchanged with only the summary instruction appended', async () => {
    const chat = vi.fn().mockImplementation(async () => new Response(''));
    vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
    const ctx = {
      operationId: 'op-1',
      serverDB: {},
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: vi.fn().mockResolvedValue('chunk-id'),
        publishStreamEvent: vi.fn().mockResolvedValue('event-id'),
      },
      toolExecutionService: {},
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;
    const tool = { function: { name: 'readFile', parameters: {} }, type: 'function' };
    const context = {
      messages: [
        { content: 'You are helpful', role: 'system' },
        { content: 'Question', role: 'user' },
      ],
      modelParameters: {
        max_tokens: undefined,
        thinking: { budget_tokens: 2048, type: 'enabled' },
      },
      preserveThinking: true,
      replayAssistantReasoning: false,
      resolvedTools: {
        enabledToolIds: ['readFile'],
        executorMap: {},
        manifestMap: {},
        promptManifestMap: {},
        sourceMap: {},
        tools: [tool],
      },
    };
    const state = {
      modelRuntimeConfig: {
        model: 'claude-opus-5-5',
        modelFacts: {
          cards: [{ id: 'claude-opus-5-5', maxOutput: 128_000, providerId: 'lobehub' }],
          model: 'claude-opus-5-5',
          provider: 'lobehub',
        },
        provider: 'lobehub',
      },
      toolChoice: 'auto',
    };
    const transport = new ServerLLMTransport(ctx);

    await transport.runAttempt({
      assistantMessageId: 'msg-1',
      attempt: 1,
      context,
      events: [],
      maxAttempts: 6,
      model: 'claude-opus-5-5',
      provider: 'lobehub',
      state,
    } as unknown as LLMAttemptInput);
    await transport.streamWithContext({
      appendMessages: [{ content: 'Summarize the conversation above', role: 'user' }],
      context: context as any,
      model: 'claude-opus-5-5',
      provider: 'lobehub',
      state: state as any,
    });

    const [[attemptPayload], [warmPayload, warmOptions]] = chat.mock.calls;
    const { messages: attemptMessages, stream: _attemptStream, ...attemptRest } = attemptPayload;
    const { messages: warmMessages, stream: warmStream, ...warmRest } = warmPayload;

    // Tools, tool choice, thinking, output cap: every cache-key input matches the run.
    expect(warmRest).toEqual(attemptRest);
    expect(attemptRest).toMatchObject({ max_tokens: 64_000, tool_choice: 'auto', tools: [tool] });
    expect(warmMessages).toEqual([
      ...attemptMessages,
      { content: 'Summarize the conversation above', role: 'user' },
    ]);
    expect(warmStream).toBe(true);
    expect(warmOptions.metadata).toMatchObject({
      topicId: 'topic-1',
      trigger: RequestTrigger.ContextCompression,
    });
  });
});

describe('ServerLLMTransport.retryPolicy · model fallback', () => {
  const screened = {
    error: {
      code: 'content_policy_violation',
      message: 'Your request was blocked by our content policy (Policy ID: similarity_match).',
    },
    errorType: 'ProviderContentPolicyViolation',
    provider: 'lobehub',
  };
  const resolve = (error: unknown, ctx: Partial<RuntimeExecutorContext> = {}) =>
    new ServerLLMTransport({
      userId: 'user-1',
      workspaceId: 'ws-1',
      ...ctx,
    } as RuntimeExecutorContext).retryPolicy.resolveFallback!({
      context: {
        messages: [
          { content: 'be brief', role: 'system' },
          {
            content: [
              { text: 'describe this', type: 'text' },
              { image_url: { url: 'https://example.com/a.png' }, type: 'image_url' },
            ],
            role: 'user',
          },
        ],
      } as any,
      error,
      model: 'gemini-4-neon',
      provider: 'lobehub',
      state: {} as any,
    });

  beforeEach(() => {
    resolveModelFallbackMock.mockReset().mockResolvedValue({ model: 'glm', provider: 'lobehub' });
  });

  it("asks for another model when a channel's own screening blocked the request", async () => {
    await expect(resolve(screened)).resolves.toEqual({
      model: 'glm',
      provider: 'lobehub',
      reason: 'content_screen',
    });
    expect(resolveModelFallbackMock).toHaveBeenCalledWith({
      modalities: ['image'],
      model: 'gemini-4-neon',
      provider: 'lobehub',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
  });

  it('keeps a refusal by the model or its vendor final', async () => {
    await expect(
      resolve({
        error: { message: 'Gemini blocked the request: PROHIBITED_CONTENT' },
        errorType: 'ProviderContentPolicyViolation',
      }),
    ).resolves.toBeUndefined();
    expect(resolveModelFallbackMock).not.toHaveBeenCalled();
  });

  it('never swaps the model a share visitor pays for', async () => {
    await expect(
      resolve(screened, { agentShareVisitor: { visitorUserId: 'visitor-1' } as any }),
    ).resolves.toBeUndefined();
    expect(resolveModelFallbackMock).not.toHaveBeenCalled();
  });
});
