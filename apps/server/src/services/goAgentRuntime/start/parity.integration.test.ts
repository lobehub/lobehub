// @vitest-environment node
/**
 * Sends the same conversations through the previous engine and through the Go
 * engine, and compares what a model vendor receives, byte for byte.
 *
 * Needs Go, a PostgreSQL server and a Redis server:
 *   AGENT_RUNTIME_INTEROP_REDIS_URL=redis://127.0.0.1:6379/9 \
 *   TEST_SERVER_DB=1 DATABASE_TEST_URL=postgres://... vitest run <this file>
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { isGoOperation } from '@lobechat/const/operationId';
import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import type { ContextFactProviders } from '@lobechat/mecha';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  aiModels,
  aiProviders,
  messagePlugins,
  messages,
  topics,
  users,
  userSettings,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import type * as SandboxContext from '@/server/modules/Mecha/ContextEngineering/providers/sandboxContext';
import { AiAgentService } from '@/server/services/aiAgent';

import { type Builder, letBuild } from './firstRequest.testHelper';
import type * as Look from './look';
import {
  activate,
  addFile,
  answer,
  basics,
  calculate,
  earlier,
  now,
  type Place,
  type Scenario,
  scenarios,
  tooLong,
} from './scenarios.testHelper';
import { runShare } from './share.testHelper';
import { openVendor } from './vendor.testHelper';
import { openWorker } from './worker.testHelper';

const { database, vendorPort } = await vi.hoisted(async () => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  const { createServer } = await import('node:net');
  const vendorPort = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
  // The previous engine downloads what is at 127.0.0.1 itself, as the local
  // file server of the desktop app. No deployment stores files there.
  const url = `http://localhost:${vendorPort}`;
  Object.assign(process.env, {
    ANTHROPIC_ENABLE_INLINE_TOOLS: '1',
    REDIS_PREFIX: `parity-${process.pid}-${Date.now()}`,
    REDIS_URL: process.env.AGENT_RUNTIME_INTEROP_REDIS_URL ?? '',
    APP_URL: url,
    DEVICE_GATEWAY_SERVICE_TOKEN: 'parity',
    DEVICE_GATEWAY_URL: url,
    S3_ENDPOINT: url,
    S3_PUBLIC_DOMAIN: url,
    S3_SET_ACL: '1',
  });
  return { database: { current: undefined as unknown }, vendorPort };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

/**
 * What serves a model of LobeHub. It may write more in one step than the engines
 * allow. They limit it only when the selected model has a card that says the same.
 */
const served: Record<string, string> = {
  'auto': 'claude-opus-4-6',
  'claude-opus-4-7': 'claude-opus-4-6',
};
const servedOf = (model: string) => served[model] ?? model;
const serving = {
  apiType: 'anthropic',
  options: { baseURL: `http://localhost:${vendorPort}` } as {
    baseURL: string;
    defaultHeaders?: Record<string, string>;
    modelIdMapping?: Record<string, string>;
  },
};
vi.mock('@/business/server/agent-share/runtime', async () =>
  (await import('./shareSlot.testHelper')).shareRuntimeSlot(),
);
vi.mock('@/business/server/agent-share/gate', async () =>
  (await import('@/server/services/aiAgent/shareGate/testSlots')).shareGateSlot(),
);
vi.mock('@/business/server/resolveExecutionModel', () => ({
  resolveExecutionModelId: async ({ model }: { model: string }) => servedOf(model),
}));
// The previous engine replaces the model and picks a channel in its runtime.
vi.mock('@/business/server/model-runtime', () => ({
  getBusinessModelRuntimeHooks: () => ({
    beforeChat: async (payload: { model: string }) => {
      payload.model = servedOf(payload.model);
    },
  }),
}));
vi.mock('@lobechat/business-model-runtime', async (original) => ({
  ...(await original<object>()),
  lobehubRouterRuntimeOptions: {
    id: 'lobehub',
    routers: async () => {
      const { apiType, options } = serving;
      return [{ apiType, options: { apiKey: 'sk-test-parity', ...options } }];
    },
  },
}));
// The new one is told the channel, and sends the request through a gateway.
vi.mock('@/business/server/agent-run/agentRuntimeModelRoute', () => ({
  resolveBilledRoute: async ({ model, provider }: { model: string; provider: string }) => {
    if (provider !== 'lobehub') return;
    const { apiType, options } = serving;
    return {
      apiType,
      billed: true,
      channelId: 'channel',
      model,
      optionsJson: JSON.stringify(options),
      provider,
      revision: 'revision',
      rewritesJson: '{}',
      routerId: provider,
    };
  },
}));

/**
 * How often an engine looked at the sandbox, and how often Go had the host look
 * at it, list all anew, or find out what else the request shows.
 */
const looked = vi.hoisted(() => ({ asked: 0, relisted: 0, sandbox: 0, shown: 0 }));
vi.mock('@/server/modules/Mecha/ContextEngineering/providers/sandboxContext', async (original) => {
  const module = await original<typeof SandboxContext>();
  return {
    ...module,
    createSandboxContextResolver: (
      options: Parameters<typeof module.createSandboxContextResolver>[0],
    ) => {
      const resolver = module.createSandboxContextResolver(options);
      return {
        ...resolver,
        wrap: ({ resolveSandboxPersistence, ...providers }: ContextFactProviders) =>
          resolver.wrap({
            ...providers,
            // The query names no order. In another one the files are told again,
            // by either engine, which would make a difference by chance.
            listSandboxFiles: async (id) =>
              ((await providers.listSandboxFiles?.(id)) ?? []).toSorted((a, b) =>
                a.name.localeCompare(b.name),
              ),
            resolveSandboxPersistence: async () => {
              looked.sandbox += 1;
              return resolveSandboxPersistence?.();
            },
          }),
      };
    },
  };
});
vi.mock('./look', async (original) => {
  const { contextLooker } = await original<typeof Look>();
  return {
    contextLooker: (db: LobeChatDatabase): ReturnType<typeof contextLooker> => {
      const look = contextLooker(db);
      return async (turn, deployment) => {
        const { facts, relist } = turn.look;
        if (facts) looked.shown += 1;
        if (relist) looked.relisted += 1;
        else if (!facts) looked.asked += 1;
        return look(turn, deployment);
      };
    },
  };
});

/** The sandbox of a conversation, with a browser that opens every page. */
const inSandbox = vi.hoisted(() => ({ plays: [] as string[][][] }));
vi.mock('@/server/services/toolExecution/serverRuntimes/conversationSandbox', () => ({
  openConversationSandbox: async () => ({
    sandbox: {
      callTool: async (_name: string, { command }: { command: string }) => {
        const [, batch] = /printf '%s' '(\[.*\])' \| agent-browser/.exec(command)!;
        // A quote inside the argument is closed, escaped and opened again.
        const commands: string[][] = JSON.parse(batch.replaceAll(String.raw`'\''`, "'"));
        inSandbox.plays.at(-1)!.push(...commands);
        const results = commands.map((command) => ({
          command,
          error: null,
          result:
            command[0] === 'open'
              ? { title: 'Numbers', url: command[1] }
              : { snapshot: '- heading "Six"' },
          success: true,
        }));
        return {
          result: {
            exitCode: 0,
            stderr: '',
            stdout: `${JSON.stringify(results)}\nlobe-exit:0`,
          },
          success: true,
        };
      },
    },
  }),
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

/** IDs made on the way and times read from the clock differ from run to run. IDs are named by their order. */
const comparable = (bodies: string[]) => {
  const known = new Map<string, string>();
  return bodies.map((body) =>
    body
      .replaceAll(
        /\b(?:(op(?:_go)?|msg|skl|thd|tpc)_(?:[\w-]{8,}|\w{1,6}(?=\.image_))|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/g,
        (id, kind = 'uuid') => {
          if (!known.has(id)) known.set(id, `${kind.slice(0, 2)}#${known.size}`);
          return known.get(id)!;
        },
      )
      // The address of a document ends with a random name.
      .replaceAll(/(?<=\/docs\/)\w{16}\b/g, 'name')
      .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)/g, (time) =>
        // The messages of a scenario have fixed times.
        time.startsWith('2026-03-04') ? time : 'now',
      ),
  );
};

const vendors = [
  ['anthropic', 'claude-sonnet-4-5-20250929'],
  ['openai', 'gpt-4o'],
  ['openai', 'gpt-5'],
  ['google', 'gemini-2.5-pro'],
  ['deepseek', 'deepseek-chat'],
] as const;

type Route = readonly [provider: string, model: string];

describe.skipIf(!redisUrl)('requests of both engines', () => {
  runShare();
  let db: LobeChatDatabase;
  let vendor: Awaited<ReturnType<typeof openVendor>>;
  let worker: Awaited<ReturnType<typeof openWorker>>;

  beforeAll(async () => {
    db = await getTestDB();
    database.current = db;
    vendor = await openVendor(vendorPort);
    worker = await openWorker({
      databaseUrl: await getTestDatabaseUrl(),
      db,
      deviceUrl: vendor.url,
      redisUrl: redisUrl!,
    });
  }, 300_000);

  afterAll(() => {
    worker?.close();
    vendor?.close();
  });

  let runs = 0;
  const run = async (
    [provider, model]: Route,
    scenarioOf: (place: Place) => Scenario,
    engine: 'go-v1' | 'legacy',
    builder: Builder = 'host',
  ) => {
    const building = letBuild(builder);
    try {
      return await play([provider, model], scenarioOf, engine);
    } finally {
      const built = building.end().map(({ firstRequestBy }) => firstRequestBy);
      expect(new Set(built)).toEqual(new Set(built.length > 0 ? [builder] : []));
    }
  };

  const play = async (
    [provider, model]: Route,
    scenarioOf: (place: Place) => Scenario,
    engine: 'go-v1' | 'legacy',
  ) => {
    const unique = `${process.pid}x${Date.now().toString(36)}x${(runs += 1)}`;
    const id = (name: string) => `${name}_${unique}`;
    const [agentId, topicId, userId] = [id('agt'), id('tpc'), id('user')];
    const place = { agentId, db, id, topicId, userId, vendor };
    const scenario = scenarioOf(place);

    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: provider,
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-test-parity', baseURL: `${vendor.url}/v1` }),
      ),
      settings: {},
      source: 'builtin',
      userId,
    });
    await db.insert(agents).values({
      chatConfig: {},
      id: agentId,
      model,
      plugins: [],
      provider,
      systemRole: 'You answer in one sentence.',
      title: 'Parity',
      ...scenario.agent,
      userId,
    });
    await db.insert(topics).values({
      agentId,
      createdAt: now,
      id: topicId,
      metadata: engine === 'go-v1' ? { harness: 'go-v1' } : {},
      title: 'A conversation',
      updatedAt: now,
      userId,
    });
    vendor.devices.length = 0;
    const prepared = await scenario.prepare?.();

    vendor.plan(scenario.replies);
    Object.assign(looked, { asked: 0, relisted: 0, sandbox: 0, shown: 0 });
    const ids = { assistantMessageId: id('msg_answer'), userMessageId: id('msg_question') };
    const sends = [
      { clientIds: ids, ...scenario.send, ...prepared },
      ...(scenario.next ? [scenario.next] : []),
    ];
    for (const send of sends) {
      const { operationId } = await new AiAgentService(db, userId, scenario.service).execAgent({
        agentId,
        appContext: { topicId },
        clientCapabilities: ['go-v1'],
        interactiveStart: true,
        prompt: 'How much is 6 times 7?',
        sentAt: now,
        trigger: 'chat',
        userInterventionConfig: { approvalMode: 'headless' },
        ...send,
      });
      expect(isGoOperation(operationId)).toBe(engine === 'go-v1');
      await vi.waitFor(
        async () => {
          const [operation] = await db
            .select()
            .from(agentOperations)
            .where(eq(agentOperations.id, operationId));
          if (['error', 'interrupted'].includes(operation.status))
            throw new Error(`${operation.status}: ${JSON.stringify(operation.error)}`);
          expect(operation.status).toBe('done');
        },
        { interval: 100, timeout: 30_000 },
      );
    }
    const bodies = comparable(vendor.requests.map(({ body }) => body.replaceAll(`_${unique}`, '')));
    expect(bodies).toHaveLength(scenario.replies.length);
    // What the interface shows of an answer, and what usage is counted by.
    const answers = await db
      .select({
        content: messages.content,
        model: messages.model,
        provider: messages.provider,
        reasoning: messages.reasoning,
        usage: messages.usage,
      })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), eq(messages.role, 'assistant')))
      .orderBy(messages.createdAt, messages.id);
    // What the interface shows of a tool.
    const cards = await db
      .select({
        apiName: messagePlugins.apiName,
        arguments: messagePlugins.arguments,
        content: messages.content,
        error: messagePlugins.error,
        identifier: messagePlugins.identifier,
        state: messagePlugins.state,
        type: messagePlugins.type,
      })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(and(eq(messages.topicId, topicId), eq(messages.role, 'tool')));
    return {
      answers,
      // By what they say: the IDs of calls that the vendor gave none are random.
      cards: comparable(
        cards.map((card) => JSON.stringify(card).replaceAll(`_${unique}`, '')).sort(),
      ),
      deviceCalls: scenario.replies
        .flatMap(({ calls = [] }) => calls)
        .filter(({ name }) => name.startsWith('lobe-local-system____')).length,
      looked: { ...looked },
      showing: scenario.showing,
      summaries: scenario.summaries ?? 0,
      requests: vendor.requests.map(({ beta, path }, index) => ({
        beta,
        body: bodies[index],
        path,
      })),
    };
  };

  /**
   * Both engines have to ask the same, for every request of the turn, and Go too when it builds the
   * first one by itself.
   */
  const compare = async (route: Route, scenarioOf: (place: Place) => Scenario) => {
    const expected = await run(route, scenarioOf, 'legacy');
    await compareGo(route, scenarioOf, expected, 'engine');
    return compareGo(route, scenarioOf, expected, 'host');
  };

  const compareGo = async (
    route: Route,
    scenarioOf: (place: Place) => Scenario,
    expected: Awaited<ReturnType<typeof run>>,
    builder: Builder,
  ) => {
    worker.log.length = 0;
    const actual = await run(route, scenarioOf, 'go-v1', builder).catch((error) => {
      throw new Error(`first request by ${builder}: ${error}\n${worker.log.join('')}`);
    });
    if (process.env.AGENT_RUNTIME_INTEROP_DUMP)
      writeFileSync(
        path.join(
          process.env.AGENT_RUNTIME_INTEROP_DUMP,
          `${expect.getState().currentTestName}-${builder}.json`.replaceAll(/[^\w.]+/g, '-'),
        ),
        JSON.stringify(
          { actual, asked: vendor.engineCalls, expected, log: worker.log.join('') },
          null,
          1,
        ),
      );
    expect(actual, `first request by ${builder}`).toEqual({ ...expected, looked: actual.looked });
    // What the previous engine does not look at costs no question either.
    const late = expected.showing === 'late' ? 1 : 0;
    expect(actual.looked.sandbox - late).toBe(expected.looked.sandbox);
    if (expected.looked.sandbox === 0) expect(actual.looked.asked).toBe(0);
    // Nobody asks for what the model does not see.
    if (expected.showing) expect(actual.looked.shown).toBeGreaterThan(0);
    else expect(actual.looked.shown).toBe(0);
    // Only a summary that a turn itself makes replaces what was listed.
    expect(actual.looked.relisted).toBe(expected.summaries);
    // The engine calls the device itself, once for each call of the model.
    expect(vendor.engineCalls.filter((type) => type === 'dispatch')).toHaveLength(
      actual.deviceCalls,
    );
    expect(worker.log.join('')).not.toMatch(/context differs|not delivered/);
    return actual.requests;
  };

  describe.each(vendors.map((route) => [route.join(' '), route] as const))(
    '%s',
    { timeout: 180_000 },
    (_route, route) => {
      it.each(Object.entries(basics))('%s', async (_name, scenario) => {
        await compare(route, scenario);
      });
    },
  );

  it.each(Object.entries(scenarios))('%s', { timeout: 180_000 }, async (_name, scenario) => {
    await compare(vendors[0], scenario);
  });

  // A stored call has no signature, the call the model wrote has.
  it.each(Object.entries(scenarios).filter(([name]) => name.includes('that is not stored')))(
    'signed calls, %s',
    { timeout: 180_000 },
    async (_name, scenario) => {
      await compare(['google', 'gemini-2.5-pro'], scenario);
    },
  );

  describe.each(Object.keys(served))(
    '%s served by another model',
    { timeout: 180_000 },
    (model) => {
      it.each(Object.entries(basics))('%s', async (_name, scenario) => {
        await compare(['lobehub', model], scenario);
      });
    },
  );

  // A pick and a custom model may be from when "off" was still "no_think".
  describe('the effort of a Hy model', { timeout: 180_000 }, () => {
    const saved = { default: 'high', levels: ['no_think', 'low', 'high'] };
    const thinking = { controlsThinking: true, default: 'no_think', levels: ['no_think', 'high'] };
    const picked =
      ([provider, model]: Route, reasoningEffort?: string, own?: object) =>
      ({ db, topicId, userId }: Place): Scenario => ({
        prepare: async () => {
          if (own)
            await db.insert(aiModels).values({
              enabled: true,
              id: model,
              providerId: provider,
              settings: { reasoningEffort: own } as never,
              source: 'custom',
              type: 'chat',
              userId,
            });
          const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
          const metadata = { ...topic.metadata, reasoningConfig: { reasoningEffort } };
          await db
            .update(topics)
            // A pick holds for the model it was made with.
            .set({ metadata: metadata as never, model, provider })
            .where(eq(topics.id, topicId));
        },
        replies: [answer],
      });
    const efforts = [
      ['no_think', 'no_think'],
      ['none', 'no_think'],
      [undefined, 'high'],
      ['high', 'high'],
    ] as const;
    const sent = (requests: { body: string }[]) => JSON.parse(requests[0].body).reasoning_effort;

    it.each(efforts)('picked %s on a card', async (pick, wire) => {
      const route = ['hunyuan', 'hy3'] as const;
      // This card has a default of its own.
      expect(sent(await compare(route, picked(route, pick)))).toBe(pick ? wire : 'low');
    });
    it.each(efforts)('picked %s on a model saved before', async (pick, wire) => {
      for (const route of [
        ['hunyuan', 'hy4-flash'],
        ['openai', 'hy4-flash'],
      ] as const)
        expect(sent(await compare(route, picked(route, pick, saved)))).toBe(wire);
      const other = ['openai', 'tencent/hy3'] as const;
      const usual = wire === 'no_think' ? 'none' : wire;
      expect(sent(await compare(other, picked(other, pick, saved)))).toBe(usual);
    });
    it.each(efforts)('picked %s where it also turns thinking off', async (pick) => {
      const route = ['openai', 'hy4-flash'] as const;
      const effort = sent(await compare(route, picked(route, pick, thinking)));
      expect(effort).toBe(pick === 'high' ? 'high' : undefined);
    });
    it.each(efforts)('picked %s where the vendor is asked for Responses', async (pick, wire) => {
      const route = ['openai', 'hy4-flash'] as const;
      const requests = await compare(route, (place) => {
        const scenario = picked(route, pick, saved)(place);
        return {
          ...scenario,
          prepare: async () => {
            await scenario.prepare!();
            await place.db
              .update(aiProviders)
              .set({ config: { enableResponseApi: true } })
              .where(eq(aiProviders.userId, place.userId));
          },
        };
      });
      const { input, reasoning } = JSON.parse(requests[0].body);
      expect(input).toBeDefined();
      expect(reasoning?.effort).toBe(wire === 'no_think' ? 'none' : wire);
    });
    it('goes by the ID that a channel sends', async () => {
      const { apiType, options } = serving;
      const route = ['lobehub', 'my-model'] as const;
      try {
        serving.apiType = 'openai';
        serving.options = { ...options, modelIdMapping: { 'my-model': 'hy3' } };
        expect(sent(await compare(route, picked(route, 'none', saved)))).toBe('no_think');
      } finally {
        Object.assign(serving, { apiType, options });
      }
    });
  });

  describe('the browser of a run without a device', { timeout: 180_000 }, () => {
    const browse = (id: string, api: string, args: object) => ({
      calls: [{ args, id, name: `builtin-browser____${api}` }],
    });
    const browsing =
      (market: object, replies: Scenario['replies']) =>
      ({ db, userId }: Place): Scenario => ({
        agent: {
          agencyConfig: { executionTarget: 'sandbox' },
          chatConfig: { enableAgentMode: true },
          plugins: ['builtin-browser'],
        },
        prepare: async () => {
          inSandbox.plays.push([]);
          await db.insert(userSettings).values({ id: userId, market });
        },
        replies,
      });
    const url = 'https://numbers.test/';

    it('is the one of its sandbox', async () => {
      const requests = await compare(
        vendors[0],
        browsing({ accessToken: 'market' }, [
          activate('call_0', 'builtin-browser'),
          browse('call_1', 'navigate', { url }),
          browse('call_2', 'snapshot', {}),
          answer,
        ]),
      );
      expect(requests[1].body).toContain('builtin-browser____navigate');
      expect(requests[3].body).toContain('Opened https://numbers.test/');
      expect(requests[3].body).toContain('heading \\"Six');
      const [previous, go] = inSandbox.plays.splice(0);
      expect(previous.map(([name]) => name)).toEqual(expect.arrayContaining(['open', 'snapshot']));
      expect(go).toEqual(previous);
      // Not a command of a device either.
      expect(vendor.engineCalls).toEqual([]);
    });
  });

  /** A model the user added, with what they said of it. */
  const custom = async (
    { db, userId }: Place,
    [providerId, id]: Route,
    row: Partial<typeof aiModels.$inferInsert>,
  ) => {
    await db
      .insert(aiModels)
      .values({ enabled: true, id, providerId, source: 'custom', type: 'chat', ...row, userId });
  };

  // Images go out as addresses. A vendor that cannot open one says so, and gets
  // the same request once more with the image in it.
  describe('an image the vendor cannot download', { timeout: 180_000 }, () => {
    const refused = { status: 400, text: 'Failed to download image from https://files.test/a.png' };
    const shown =
      (replies: Scenario['replies'], gone = false) =>
      (place: Place): Scenario => ({
        prepare: async () => {
          const fileIds = [await addFile(place, 'new.png')];
          if (gone) place.vendor.files.clear();
          return { fileIds };
        },
        replies,
      });
    it.each([
      ['openai', 'gpt-4o'],
      ['openai', 'gpt-5'],
      ['qwen', 'qwen3-vl-plus'],
    ] as const)('%s %s', async (...route) => {
      const [first, second, ...more] = await compare(route, shown([refused, answer]));
      expect(first.body).not.toContain('data:image');
      expect(second.body).toContain('data:image/png;base64,');
      expect(more).toEqual([]);
    });
    it('gets no address again of an image that is gone', async () => {
      const [first, second] = await compare(vendors[1], shown([refused, answer], true));
      const linked = /"image_url":\{[^}]*"url":"http/;
      expect(first.body).toMatch(linked);
      expect(second.body).not.toMatch(linked);
    });
  });

  describe('a model of the user that thinks', { timeout: 180_000 }, () => {
    const thought =
      (route: Route, preserveThinking?: boolean) =>
      (place: Place): Scenario => ({
        prepare: async () => {
          await earlier(place);
          await place.db
            .update(messages)
            .set({ reasoning: { content: 'They are polite.' } })
            .where(and(eq(messages.topicId, place.topicId), eq(messages.role, 'assistant')));
          await custom(place, route, {
            abilities: { functionCall: true, reasoning: true },
            config: { chatConfig: { preserveThinking } },
          });
        },
        replies: [calculate('call_0'), answer],
      });
    it.each([
      ['qwen', 'qwen3.7-mine', true],
      ['zhipu', 'glm-5-mine', true],
      ['cerebras', 'mine', true],
      ['groq', 'mine', true],
      // It has no field for the thinking of others.
      ['openai', 'mine', false],
      // It checks that its thinking still fits the history.
      ['openai', 'claude-mine', false],
    ] as const)('%s %s', async (provider, model, replays) => {
      const route = [provider, model] as const;
      const kept = await compare(route, thought(route, true));
      expect(kept[0].body.includes('They are polite.')).toBe(replays);
      const dropped = await compare(route, thought(route, false));
      expect(dropped[0].body).not.toContain('They are polite.');
      await compare(route, thought(route));
    });
  });

  // Claude signs what it thinks. Newer models check that it still follows what it followed.
  describe('what Claude thought in earlier answers', { timeout: 180_000 }, () => {
    const checked = ['anthropic', 'claude-opus-5-6'] as const;
    const unchecked = ['anthropic', 'claude-sonnet-4-5-20250929'] as const;
    const settings = {
      'by default': undefined,
      'and may drop what no longer fits': {
        dropMismatchedThinking: true,
        preserveThinking: true,
      },
      'and may not drop it': { dropMismatchedThinking: false, preserveThinking: true },
      'and is told not to replay it': { dropMismatchedThinking: true, preserveThinking: false },
    };
    type Setting = keyof typeof settings;
    const signed = (thinking: string) => JSON.stringify(`signed ${thinking}`);

    /** What the user chose for the model, and an answer it once thought about. */
    const before =
      (setting: Setting, scenario: Omit<Scenario, 'prepare'>, author: Route = checked) =>
      (place: Place): Scenario => ({
        ...scenario,
        prepare: async () => {
          await earlier(place);
          const [provider, model] = author;
          await place.db
            .update(messages)
            .set({
              model,
              provider,
              reasoning: { content: 'They are polite.', signature: 'signed They are polite.' },
            })
            .where(and(eq(messages.topicId, place.topicId), eq(messages.role, 'assistant')));
          for (const route of [checked, unchecked])
            await custom(place, route, {
              abilities: { functionCall: true, reasoning: true },
              config: { chatConfig: settings[setting] },
              source: 'builtin',
            });
        },
      });
    const thinks = (...thoughts: string[]) => ({ ...calculate('call_0'), thoughts });
    const again = 'And 6 times 8?';

    describe.each([
      ['a model that checks', checked],
      ['a model that does not', unchecked],
    ] as const)('%s', (_name, route) => {
      it.each(Object.keys(settings) as Setting[])('%s', async (setting) => {
        const requests = await compare(
          route,
          before(setting, {
            next: { prompt: again },
            replies: [thinks('One thought.'), answer, { text: 'It is 48.' }],
          }),
        );
        const replays = setting !== 'and is told not to replay it';
        const [first, , last] = requests;
        expect(first.body.includes(signed('They are polite.'))).toBe(replays);
        expect(last.body.includes(signed('One thought.'))).toBe(replays);
        const drops = route === checked && replays && setting !== 'and may not drop it';
        for (const { beta, body } of requests) {
          expect(body.includes('"block_binding"')).toBe(
            Boolean(beta?.includes('thinking-binding-controls')),
          );
          expect(body).not.toContain('dropMismatchedThinking');
        }
        if (!drops) expect(first.body).not.toContain('"block_binding"');
        if (setting === 'and may drop what no longer fits' && drops)
          expect(first.body).toContain('"block_binding"');
      });
    });

    it('is left out of an answer with several blocks, whose signatures cannot be kept', async () => {
      const [, , last] = await compare(
        checked,
        before('by default', {
          next: { prompt: again },
          replies: [thinks('One thought.', 'Another one.'), answer, { text: 'It is 48.' }],
        }),
      );
      expect(last.body).toContain(signed('They are polite.'));
      expect(last.body).not.toMatch(/One thought|Another one/);
    });

    it.each([
      ['another model of Claude', checked, unchecked],
      ['a model that checks', unchecked, checked],
    ] as const)('goes on with %s', async (_name, from, [provider, model]) => {
      await compare(
        from,
        before(
          'and may drop what no longer fits',
          {
            next: { model, prompt: again, provider },
            replies: [thinks('One thought.'), answer, thinks('More.'), { text: 'It is 48.' }],
          },
          from,
        ),
      );
    });

    it('came from another vendor', async () => {
      await compare(
        checked,
        before('by default', { replies: [thinks('One thought.'), answer] }, ['openai', 'gpt-5']),
      );
    });

    describe('where tools are declared inside of the conversation', () => {
      beforeAll(() => {
        serving.options.defaultHeaders = { 'anthropic-beta': 'inline-tools-2026-09-15' };
      });
      afterAll(() => {
        delete serving.options.defaultHeaders;
      });
      it.each(Object.keys(settings) as Setting[])('%s', async (setting) => {
        const route = ['lobehub', 'claude-opus-5-6'] as const;
        const [first, second] = await compare(route, (place) => {
          const scenario = before(
            setting,
            {
              replies: [
                { ...activate('call_0', 'builtin-calculator'), thoughts: ['One thought.'] },
                calculate('call_1'),
                answer,
              ],
            },
            route,
          )(place);
          return {
            ...scenario,
            prepare: async () => {
              await scenario.prepare!();
              await custom(place, route, {
                abilities: { functionCall: true, reasoning: true },
                config: { chatConfig: settings[setting] },
                // LobeHub's own card says for which model there is a choice.
                settings: { extendParams: ['preserveThinking'] },
                source: 'builtin',
              });
            },
          };
        });
        expect(second.body).toContain('"tool_addition"');
        // Without a choice of the user there is no default here.
        const replays = settings[setting]?.preserveThinking === true;
        expect(second.body.includes(signed('One thought.'))).toBe(replays);
        expect(Boolean(first.beta?.includes('thinking-binding-controls'))).toBe(
          setting === 'and may drop what no longer fits',
        );
        expect(first.beta).toContain('inline-tools-2026-09-15');
      });
    });
  });

  it.each([
    ['openai', 'gpt-4o'],
    ['openai', 'gpt-5'],
  ] as const)(
    'an answer that %s %s declined is in the history',
    { timeout: 180_000 },
    async (...route) => {
      const [, last] = await compare(route, () => ({
        next: { prompt: 'Why not?' },
        replies: [{ refusal: 'I cannot help with that.' }, answer],
      }));
      expect(last.body).toContain('I cannot help with that.');
    },
  );

  // Half of the window may be used before older messages are summarized.
  describe('a model whose window only the user knows', { timeout: 180_000 }, () => {
    const route = ['anthropic', 'my-claude'] as const;
    const grown =
      (contextWindowTokens: number | null, summaries: number) =>
      (place: Place): Scenario => ({
        prepare: async () => {
          await earlier(place);
          await custom(place, route, { contextWindowTokens });
        },
        replies: [
          { ...calculate('call_0'), ...tooLong },
          ...(summaries ? [{ text: 'They calculated.' }] : []),
          answer,
        ],
        summaries,
      });
    it.each([
      ['as large as they said', 150_000, 1],
      ['a million when they said nothing', null, 0],
      ['a million when they said zero', 0, 0],
    ] as const)('is %s', async (_name, window, summaries) => {
      await compare(route, grown(window, summaries));
    });
  });

  // Only with a header and a switch, which production has, does a request declare
  // tools where the model activated them.
  describe('tools declared inside of the conversation', { timeout: 180_000 }, () => {
    beforeAll(() => {
      serving.options.defaultHeaders = { 'anthropic-beta': 'inline-tools-2026-09-15' };
      served['claude-opus-4-7'] = 'claude-opus-4-8';
    });
    afterAll(() => {
      delete serving.options.defaultHeaders;
      served['claude-opus-4-7'] = 'claude-opus-4-6';
    });

    it.each(Object.entries(basics).filter(([name]) => name.includes('tool')))(
      '%s',
      async (_name, scenario) => {
        const requests = await compare(['lobehub', 'claude-opus-4-7'], scenario);
        expect(requests.some(({ body }) => body.includes('"tool_addition"'))).toBe(true);
      },
    );
  });
});
