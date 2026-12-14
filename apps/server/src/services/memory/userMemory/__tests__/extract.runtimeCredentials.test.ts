// @vitest-environment node
import { ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryAgentConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { initModelRuntimeWithUserPayload } from '@/server/modules/ModelRuntime';

import type { MemoryExtractionExecutorContext } from '../extract/context';
import { getRuntime, resolveRuntimeAgentConfig } from '../extract/runtime';
import type { ResolvedMemoryServiceConfig } from '../extract/types';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeWithUserPayload: vi.fn(() => ({ source: 'deployment-config' })),
}));

const providerRuntime = { embeddings: vi.fn() };

beforeEach(() => {
  vi.spyOn(ModelRuntime, 'createProviderRuntime').mockReturnValue(providerRuntime as any);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(initModelRuntimeWithUserPayload).mockClear();
});

const ollamaEmbedding: MemoryAgentConfig = {
  model: 'nomic-embed-text-v2-moe:latest',
  provider: 'ollama',
};

describe('resolveRuntimeAgentConfig', () => {
  it('uses an Ollama vault that holds only an endpoint', async () => {
    await resolveRuntimeAgentConfig(ollamaEmbedding, {
      ollama: { baseURL: 'http://ollama:11434' } as any,
    });

    expect(ModelRuntime.createProviderRuntime).toHaveBeenCalledWith(
      'ollama',
      expect.objectContaining({ baseURL: 'http://ollama:11434' }),
    );
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
  });

  // #15695: the fallback used to build a bare SDK client, ignoring OLLAMA_PROXY_URL and friends.
  it('falls back to the provider deployment config when no memory credentials are set', async () => {
    const runtime = await resolveRuntimeAgentConfig(ollamaEmbedding, {}, { userId: 'u1' });

    expect(initModelRuntimeWithUserPayload).toHaveBeenCalledWith('ollama', {}, { userId: 'u1' });
    expect(runtime).toEqual({ source: 'deployment-config' });
  });

  it('keeps memory-specific credentials on the direct runtime', async () => {
    await resolveRuntimeAgentConfig(
      { ...ollamaEmbedding, baseURL: 'http://gpu-box:11434' },
      {},
      { userId: 'u1' },
    );

    expect(ModelRuntime.createProviderRuntime).toHaveBeenCalledWith('ollama', {
      apiKey: undefined,
      baseURL: 'http://gpu-box:11434',
      userId: 'u1',
    });
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
  });
});

describe('getRuntime', () => {
  // #15695: an OpenAI key saved for chat used to catch the Ollama embedding model and send it to
  // api.openai.com.
  it('never embeds through another agent provider vault', async () => {
    const ctx = {
      embeddingPreferredProviders: undefined,
      gatekeeperPreferredProviders: undefined,
      layerPreferredProviders: undefined,
      runtimeCache: new Map(),
    } as unknown as MemoryExtractionExecutorContext;
    const chatAgent: MemoryAgentConfig = { model: 'gpt-5-mini', provider: 'openai' };
    const config = {
      agents: { embedding: ollamaEmbedding, gatekeeper: chatAgent, layerExtractor: chatAgent },
      overrides: {
        embedding: { model: false, provider: false },
        gatekeeper: { model: false, provider: false },
        layerExtractor: { model: false, provider: false },
      },
    } as unknown as ResolvedMemoryServiceConfig;

    await getRuntime(ctx, 'u1', config, { openai: { apiKey: 'sk-chat' } as any });

    const providers = vi.mocked(ModelRuntime.createProviderRuntime).mock.calls.map(([p]) => p);
    // gatekeeper and layer extractor use the OpenAI vault; embedding does not.
    expect(providers).toEqual(['openai', 'openai']);
    expect(initModelRuntimeWithUserPayload).toHaveBeenCalledWith('ollama', {}, { userId: 'u1' });
  });
});
