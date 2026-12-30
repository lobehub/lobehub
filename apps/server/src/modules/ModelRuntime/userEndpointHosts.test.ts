// @vitest-environment node
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import https from 'node:https';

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
  open: Set<string>;
}

const calls = new AsyncLocalStorage<Asked>();
network.record = (host, guarded) => calls.getStore()?.[guarded ? 'guarded' : 'open'].add(host);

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

const messages = [{ content: 'hello', role: 'user' }];
// One model of every vendor that a gateway forwards to a runtime of its own.
const models = ['m', 'claude-sonnet-4-5', 'gemini-2.5-pro', 'grok-4', 'deepseek-chat', 'gpt-5'];
const generate = (model: string) => ({ model, params: { prompt: 'a cat' } });

const patience = (call: Promise<unknown>) =>
  Promise.race([call.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]);

const askedBy = async (provider: string, address?: string, chatModels = models) => {
  const asked: Asked = { guarded: new Set(), open: new Set() };
  const field = provider === 'cloudflare' ? 'cloudflareBaseURLOrAccountID' : 'baseURL';
  const typed = address ?? (provider === 'cloudflare' ? 'account' : undefined);

  await calls.run(asked, async () => {
    const run = async (method: string, payload?: unknown) => {
      const runtime: any = initModelRuntimeWithUserPayload(provider, {
        apiKey: 'user-key',
        [field]: typed,
      });
      await runtime[method]?.(payload);
    };
    await Promise.all(
      [
        ...chatModels.map((model) => run('chat', { messages, model, temperature: 0 })),
        run('models'),
        run('embeddings', { dimensions: 8, input: 'hello', model: 'm' }),
        run('createImage', generate(chatModels[0])),
        run('createVideo', generate(chatModels[0])),
        run('handlePollVideoStatus', 'task'),
        run('textToSpeech', { input: 'hello', model: 'speech-02', voice: 'v' }),
      ].map(patience),
    );
  });

  return { guarded: [...asked.guarded].sort(), open: [...asked.open].sort() };
};

// ComfyUI is called by a service with its own check; LobeHub belongs to the deployment.
const providers = Object.keys(providerRuntimeMap).filter(
  (provider) => !['comfyui', 'lobehub'].includes(provider),
);

const forEveryProvider = async <T>(ask: (provider: string) => Promise<T>) =>
  Object.fromEntries(
    await Promise.all(providers.map(async (provider) => [provider, await ask(provider)] as const)),
  );

describe('the hosts a provider asks', async () => {
  const own = await forEveryProvider((provider) => askedBy(provider));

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
      expect(asked.openai).toEqual({ guarded: [host], open: [] });
    },
    60_000,
  );

  it('do not depend on the model', async () => {
    const odd = ['https://other.test/m', '//other.test/m', '/&user@other.test/m', '@other.test'];
    for (const address of [undefined, 'https://user.test/v1']) {
      const asked = await forEveryProvider((provider) => askedBy(provider, address, odd));
      const named = Object.entries(asked).filter(([, { guarded, open }]) =>
        [...guarded, ...open].some((name) => name.includes('other.test')),
      );

      expect(Object.fromEntries(named)).toEqual({});
    }
  }, 60_000);
});
