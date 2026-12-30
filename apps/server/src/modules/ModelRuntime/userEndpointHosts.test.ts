// @vitest-environment node
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import https from 'node:https';

import { LOBE_DEFAULT_MODEL_LIST } from 'model-bank';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { providerRuntimeMap } from '../../../../../packages/model-runtime/src/runtimeMap';
import { initModelRuntimeWithUserPayload } from './index';

/**
 * The guard protects requests to the host of the address a user typed. That only
 * holds when a provider, whatever it adds to or cuts from the address, still
 * calls this host. So every runtime is called here, with a network that only
 * writes down who was asked, and whether through the guard.
 */

vi.mock('@/envs/llm', () => ({ getLLMConfig: vi.fn(() => ({})) }));
vi.mock('@/server/globalConfig', () => ({ getServerAiProviderConfig: vi.fn() }));

const network = vi.hoisted(() => {
  const original = globalThis.fetch;
  return { fetch: original, original, record: (_host: string, _guarded: boolean) => {} };
});

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const hostOf = (input: any) => new URL(input.url ?? input).hostname;
  const refuse = async () => Response.json({ error: { message: 'no' } }, { status: 400 });
  // Before a provider is loaded: one that keeps the fetch it finds is caught too.
  globalThis.fetch = ((input: any) => {
    network.record(hostOf(input), false);
    return refuse();
  }) as typeof fetch;

  return {
    ...(await importOriginal<Record<string, unknown>>()),
    createSsrfSafeFetch: () => (input: any) => {
      network.record(hostOf(input), true);
      return refuse();
    },
    ssrfSafeAgent: () => 'guarded',
  };
});

interface Asked {
  guarded: Set<string>;
  /** The methods that asked somebody. */
  methods: Set<string>;
  open: Set<string>;
}

const calls = new AsyncLocalStorage<{ asked: Asked; method: string }>();
network.record = (host, guarded) => {
  const call = calls.getStore();
  call?.asked[guarded ? 'guarded' : 'open'].add(host);
  call?.asked.methods.add(call.method);
};

const nodeRequests = [http, https].flatMap((module) =>
  (['request', 'get'] as const).map((method) => {
    const original = module[method];
    module[method] = ((target: any, options: any) => {
      const url = typeof target === 'string' ? new URL(target) : target;
      network.record(url.hostname ?? url.host, (options?.agent ?? target.agent) === 'guarded');
      throw new Error('no');
    }) as any;
    return () => {
      module[method] = original as any;
    };
  }),
);

afterAll(() => {
  globalThis.fetch = network.original;
  for (const restore of nodeRequests) restore();
});

// Every refused request is logged.
for (const level of ['error', 'log', 'warn'] as const)
  vi.spyOn(console, level).mockImplementation(() => {});

const messages = [{ content: 'hello', role: 'user' }];
// One model of every vendor that a gateway forwards to a runtime of its own.
const models = ['m', 'claude-sonnet-4-5', 'gemini-2.5-pro', 'grok-4', 'deepseek-chat', 'gpt-5'];
const audio = new File(['hello'], 'hello.mp3', { type: 'audio/mpeg' });
const picture = 'data:image/png;base64,iVBORw0KGgo=';
const schema = { name: 'answer', schema: { properties: {}, type: 'object' } };

/** The models of a provider that generate something: their APIs differ by model. */
const modelsOf = (provider: string, type: string) => [
  'm',
  ...new Set(
    LOBE_DEFAULT_MODEL_LIST.filter(
      (model) => model.providerId === provider && model.type === type,
    ).map(({ id }) => id),
  ),
];

/** Every method of a runtime that asks somebody, and what it is called with. */
const requestsOf = (provider: string, chatModels: string[]): [string, ...unknown[]][] => [
  ...chatModels.flatMap((model): [string, ...unknown[]][] => [
    ['chat', { messages, model, temperature: 0 }],
    ['generateObject', { messages, model, schema }],
  ]),
  ['createImage', { model: chatModels[0], params: { prompt: 'a cat' } }],
  ['createVideo', { model: chatModels[0], params: { prompt: 'a cat' } }],
  ...modelsOf(provider, 'image').flatMap((model): [string, ...unknown[]][] => [
    ['createImage', { model, params: { prompt: 'a cat' } }],
    ['createImage', { model, params: { imageUrls: [picture], prompt: 'a cat' } }],
  ]),
  ...modelsOf(provider, 'video').flatMap((model): [string, ...unknown[]][] => [
    ['createVideo', { model, params: { prompt: 'a cat' } }],
    ['createVideo', { model, params: { imageUrl: picture, prompt: 'a cat' } }],
    ['handlePollVideoStatus', 'task', model],
  ]),
  ...modelsOf(provider, 'text2music').flatMap((model): [string, ...unknown[]][] => [
    ['createMusic', { model, params: { lyrics: 'la', prompt: 'a song' } }],
    ['handlePollMusicStatus', 'task', model],
  ]),
  ...['speech-02', ...modelsOf(provider, 'tts')].map((model): [string, ...unknown[]] => [
    'textToSpeech',
    { input: 'hello', model, voice: 'a'.repeat(32) },
  ]),
  ...modelsOf(provider, 'asr').map((model): [string, ...unknown[]] => [
    'transcribe',
    { file: audio, model },
  ]),
  ...modelsOf(provider, 'decision').map((model): [string, ...unknown[]] => [
    'decide',
    { model, questions: { good: { instructions: 'Is it?', type: 'boolean' } }, state: 'hello' },
  ]),
  ['checkCredentials'],
  ['embeddings', { dimensions: 8, input: 'hello', model: 'm' }],
  [
    'handleCreateVideoWebhook',
    { body: { file_id: 'file', id: 'task', status: 'success', task_id: 'task' } },
  ],
  ['models'],
  ['pullModel', { model: 'm' }],
];

const askedBy = async (provider: string, address?: string, chatModels = models) => {
  const asked: Asked = { guarded: new Set(), methods: new Set(), open: new Set() };
  const field = provider === 'cloudflare' ? 'cloudflareBaseURLOrAccountID' : 'baseURL';
  const typed = address ?? (provider === 'cloudflare' ? 'account' : undefined);

  const runtime: any = initModelRuntimeWithUserPayload(provider, {
    apiKey: 'user-key',
    [field]: typed,
  });

  await Promise.allSettled(
    requestsOf(provider, chatModels).map(([method, ...payload]) =>
      calls.run({ asked, method }, () => runtime[method](...payload)),
    ),
  );

  return {
    guarded: [...asked.guarded].sort(),
    methods: [...asked.methods].sort(),
    open: [...asked.open].sort(),
  };
};

// ComfyUI is called by a service with its own check; LobeHub belongs to the deployment.
// Bedrock takes a region instead of an address, and AWS's library connects by itself.
const providers = Object.keys(providerRuntimeMap).filter(
  (provider) => !['bedrock', 'comfyui', 'lobehub'].includes(provider),
);

const forEveryProvider = async (ask: (provider: string) => ReturnType<typeof askedBy>) =>
  Object.fromEntries(
    await Promise.all(providers.map(async (provider) => [provider, await ask(provider)] as const)),
  );

describe('the hosts a provider asks', async () => {
  // Azure AI has no address of its own.
  const own = await forEveryProvider(async (provider) =>
    provider === 'azureai' ? { guarded: [], methods: [], open: [] } : askedBy(provider),
  );

  it.each([
    ['a common address', 'https://user.test/v1', 'user.test'],
    ['white space around it', '\u00A0https://user.test/v1\t', 'user.test'],
    ['a path that is cut', 'https://user.test/anthropic/v1/messages', 'user.test'],
    ['a version inside of a path', 'https://user.test/v2.example/x', 'user.test'],
    ['a path of special characters', 'https://user.test/&user@other.test/v1', 'user.test'],
    ['a host that looks like a version', 'https://v1', 'v1'],
    ['a host that starts like a version', 'https://v2.user.test/v2', 'v2.user.test'],
    ['a host that looks like a path', 'https://anthropic', 'anthropic'],
    ['a host that looks like another path', 'https://compatible-mode/v1', 'compatible-mode'],
  ])(
    'are its own and the host of the typed address: %s',
    async (_name, address, host) => {
      const asked = await forEveryProvider((provider) => askedBy(provider, address));
      const others = Object.entries(asked).filter(
        ([provider, { guarded, open }]) =>
          guarded.some((name) => name !== host) ||
          open.some((name) => !own[provider].open.includes(name)),
      );

      expect(Object.fromEntries(others)).toEqual({});
      expect(asked.openai).toMatchObject({ guarded: [host], open: [] });
    },
    60_000,
  );

  it('are asked by every provider and every method', () => {
    const silent = Object.entries(own).filter(([, { methods }]) => methods.length === 0);
    expect(silent.map(([provider]) => provider)).toEqual(['azureai']);

    expect([...new Set(Object.values(own).flatMap(({ methods }) => methods))].sort()).toEqual(
      [...new Set(requestsOf('openai', models).map(([method]) => method))].sort(),
    );
  });

  it('do not depend on the model', async () => {
    const odd = ['https://other.test/m', '//other.test/m', '/&user@other.test/m', '@other.test'];
    for (const address of [undefined, 'https://user.test/v1']) {
      const asked = await forEveryProvider((provider) =>
        askedBy(provider, address ?? (provider === 'azureai' ? 'https://user.test' : address), odd),
      );
      const named = Object.entries(asked).filter(([, { guarded, open }]) =>
        [...guarded, ...open].some((name) => name.includes('other.test')),
      );

      expect(Object.fromEntries(named)).toEqual({});
    }
  }, 60_000);
});
