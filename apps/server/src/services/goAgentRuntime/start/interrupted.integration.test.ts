// @vitest-environment node
/**
 * A vendor that loses the connection in the middle of an answer the platform pays for, on the
 * previous engine and on the Go engine: both ask again, and neither keeps anything of what broke
 * off.
 *
 * Runs like parity.integration.test.ts.
 */
import type { CreateRouterRuntimeOptions } from '@lobechat/model-runtime';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Scenario } from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';
import type { Reply } from './vendor.testHelper';
import { SHOWN } from './worker.testHelper';

const { database, vendorUrl } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `interrupted-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return { database: { current: undefined as unknown }, vendorUrl: { current: '' } };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

// A deployment that pays for the model: the previous engine calls it through a router, and the Go
// engine through the model gateway.
vi.mock('@lobechat/business-model-runtime', async (original) => ({
  ...(await original<object>()),
  lobehubRouterRuntimeOptions: {
    id: 'lobehub',
    routers: async (_, { model }) => [
      {
        apiType: 'google',
        id: 'router',
        models: [model!],
        options: [{ apiKey: 'offline', baseURL: vendorUrl.current, id: 'channel' }],
      },
    ],
    onRouteAttemptFinished: async () => {},
    // Another channel answers only for one that said nothing.
    shouldFallbackChatAttempt: ({ outcome }) => outcome === 'empty',
  } satisfies CreateRouterRuntimeOptions,
}));
vi.mock('@/business/server/model-runtime', async (original) => ({
  ...(await original<object>()),
  getBusinessModelRuntimeHooks: () => {
    const show = (error: object) => void Object.assign(error, { _responseBody: { ...SHOWN } });
    return { onChatError: show, onChatStreamError: show };
  },
}));
vi.mock('@/business/server/agent-run/agentRuntimeModelRoute', () => ({
  resolveBilledRoute: async ({ model, provider }: { model: string; provider: string }) => ({
    apiType: 'google',
    billed: true,
    channelId: 'channel',
    model,
    optionsJson: JSON.stringify({ baseURL: vendorUrl.current }),
    provider,
    revision: 'revision',
    rewritesJson: '{}',
    routerId: 'router',
  }),
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

interface Stored {
  messages: { content: string; reasoning: unknown; role: string }[];
  runs: { error: unknown; llmCalls: number; status: string }[];
}

describe.skipIf(!redisUrl)('answers of Gemini that break off', { timeout: 180_000 }, () => {
  runShare();
  let players: Players;

  beforeAll(async () => {
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
    vendorUrl.current = players.vendor.url;
  }, 300_000);
  afterAll(() => players?.close());

  const play = async (scenario: Omit<Scenario, 'agent'>) => {
    const { requests, stored } = await players.compare(() => ({
      ...scenario,
      agent: { model: 'gemini-2.5-pro', provider: 'lobehub' },
    }));
    return { bodies: requests.map(({ body }) => body), stored: stored.at(-1) as Stored };
  };
  /** Thinks, signs that and begins to write before the connection is lost. */
  const broken: Reply = { cut: 2, text: 'Broken-off answer', thoughts: ['Broken-off thought.'] };

  it('asks again and keeps nothing of what broke off', async () => {
    const { bodies, stored } = await play({
      act: async ({ send, until }) => {
        await until('done');
        await send({
          clientIds: players.newIds(),
          prompt: 'And now?',
          userInterventionConfig: { approvalMode: 'headless' },
        });
      },
      replies: [broken, broken, { text: 'I can write.' }, { text: 'Nothing.' }],
    });

    expect(bodies).toHaveLength(4);
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[2]).toBe(bodies[0]);
    expect(bodies[3]).toContain('I can write.');
    expect(JSON.stringify([bodies, stored])).not.toMatch(/Broken-off|c2lnbmVk/);
    expect(stored.messages.map(({ content }) => content)).toEqual([
      'What can you do?',
      'I can write.',
      'And now?',
      'Nothing.',
    ]);
  });

  it('ends with the interruption once it was asked three times', async () => {
    const { bodies, stored } = await play({
      end: 'error',
      replies: [broken, broken, broken, { text: 'Nobody asks for this.' }],
    });

    expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
    expect(stored.runs).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({
          body: expect.objectContaining(SHOWN),
          type: 'ProviderStreamInterrupted',
        }),
        status: 'error',
      }),
    ]);
  });
});
