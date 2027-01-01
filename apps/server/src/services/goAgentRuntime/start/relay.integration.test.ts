// @vitest-environment node
/**
 * Conversations with a model that only a device of the user reaches, on the
 * previous engine and on the Go engine: what the device is given, what the model
 * is asked, what is stored and what the trace says are compared. Then everything
 * that can go wrong on the way, against the real Go engine.
 *
 * Runs like parity.integration.test.ts.
 */
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agents, aiModels, aiProviders, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  DEFAULT_LLM_RELAY_DEADLINES,
  UNLIMITED_LLM_RELAY_DEADLINES,
} from '@/server/modules/AgentRuntime/llmRelay/protocol';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { type AskedCall, local, openDevice, openStore } from './device.testHelper';
import {
  agentId,
  now,
  operationsOf,
  rowsOf,
  type Scenario,
  type Stage,
  storedIn,
  topicId,
  userId,
} from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';

const { database, ports } = await vi.hoisted(async () => {
  const { createServer } = process.getBuiltinModule('node:net');
  const free = () =>
    new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
  const ports = { gateway: await free(), store: await free() };
  Object.assign(process.env, {
    AGENT_LLM_RELAY_CLIENT_WAIT_MS: '10000',
    ENABLE_AGENT_S3_TRACING: '1',
    FEATURE_FLAGS: '+agent_llm_relay',
    KEY_VAULTS_SECRET: 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=',
    REDIS_PREFIX: `relay-${process.pid}-${Date.now()}`,
    REDIS_URL: process.env.AGENT_RUNTIME_INTEROP_REDIS_URL ?? '',
    S3_ACCESS_KEY_ID: 'relay',
    S3_BUCKET: 'lobehub',
    S3_ENABLE_PATH_STYLE: '1',
    S3_ENDPOINT: `http://127.0.0.1:${ports.store}`,
    S3_REGION: 'auto',
    S3_SECRET_ACCESS_KEY: 'relay',
    // The stand-in for the vendors listens on this machine.
    SSRF_ALLOW_PRIVATE_IP_ADDRESS: '1',
  });
  return { database: { current: undefined as unknown }, ports };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));
// Clients follow runs of both engines at one gateway. Its address is known once the engine runs.
vi.mock('@/envs/app', async (original) => {
  const { appEnv, ...rest } = await original<{ appEnv: object }>();
  return {
    ...rest,
    appEnv: new Proxy(appEnv, {
      get: (env, name) => {
        if (name === 'AGENT_GATEWAY_INTERNAL_URL') return `http://127.0.0.1:${ports.gateway}`;
        if (name === 'AGENT_GATEWAY_URL') return process.env.AGENT_RUNTIME_GATEWAY_URL;
        if (name === 'AGENT_GATEWAY_SERVICE_TOKEN') return 'service-token-of-the-gateway';
        return Reflect.get(env, name);
      },
    }),
  };
});

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

interface Talk {
  messages: Record<string, unknown>[];
  runs: Record<string, unknown>[];
}

/** The rest of the traces goes to the bucket of this process. */
const recordings = {
  AGENT_RUNTIME_S3_ACCESS_KEY_ID: 'relay',
  AGENT_RUNTIME_S3_BUCKET: 'recordings',
  AGENT_RUNTIME_S3_ENABLE_PATH_STYLE: '1',
  AGENT_RUNTIME_S3_ENDPOINT: `http://127.0.0.1:${ports.store}`,
  AGENT_RUNTIME_S3_REGION: 'auto',
  AGENT_RUNTIME_S3_SECRET_ACCESS_KEY: 'relay',
};

describe.skipIf(!redisUrl)('a model that only a device of the user reaches', () => {
  runShare();
  let db: LobeChatDatabase;
  let players: Players;
  let device: Awaited<ReturnType<typeof openDevice>>;
  let store: Awaited<ReturnType<typeof openStore>>;

  beforeAll(async () => {
    store = await openStore(ports.store);
    device = await openDevice(() => players.vendor.url, ports.gateway);
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!), recordings);
    db = players.db;
  }, 300_000);

  afterAll(() => {
    players?.close();
    device?.close();
    store?.close();
  });
  beforeEach(() => device.reset());

  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const headless = { approvalMode: 'headless' as const };
  const asking = { allowList: [], approvalMode: 'allow-list' as const };

  /** The provider that is called from the device, and the agent that uses it. */
  const provide = async (tx: LobeChatDatabase) => {
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await tx.insert(aiProviders).values({
      enabled: true,
      fetchOnClient: true,
      id: local.provider,
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-only-lobehub-has-this', baseURL: 'http://127.0.0.1:1/v1' }),
      ),
      settings: { sdkType: 'openai' } as never,
      source: 'custom',
      userId,
    });
    await tx.insert(aiModels).values({
      abilities: { functionCall: true },
      contextWindowTokens: 64_000,
      enabled: true,
      id: local.model,
      providerId: local.provider,
      userId,
    });
  };
  const onDevice = (scenario: Scenario): Scenario => ({
    ...scenario,
    agent: { ...local, ...scenario.agent },
    prepare: async (tx) => {
      await provide(tx);
      await scenario.prepare?.(tx);
    },
    // Each wait begins and ends at a time of its own.
    read: async (tx) =>
      JSON.parse(
        JSON.stringify(await (scenario.read ?? storedIn)(tx)).replaceAll(
          /"(expiresAt|waitedSince)":"[^"]+"/g,
          '"$1":"later"',
        ),
      ),
    send: { llmExecutor: device.page.executor(), ...scenario.send },
  });

  const named = (text: string) =>
    text
      .replaceAll(/\b(op|thd)_[\w-]+/g, '$1')
      // A message that waited is dated by when it was queued.
      .replaceAll(/sent_at time=\\"(?!2026-03-04)[^"]+"/g, 'sent_at time=\\"later\\"');
  /** What the gateway passed on and the device got, without what differs between any two runs. */
  const given = (calls: AskedCall[]) =>
    calls.map(({ channel, data, payload }) => {
      const { callId: _, deadlines, leaseToken, operationId, ...rest } = data;
      expect(leaseToken).toBeTruthy();
      // The device has a key of its own.
      if (payload) expect(payload).not.toContain('sk-only-lobehub-has-this');
      return {
        ...rest,
        assistantMessageId: rest.assistantMessageId && 'message',
        deadlines: { ...deadlines, totalMs: 0 },
        ofParent: channel !== operationId,
        payload: payload && named(payload),
      };
    });

  /** What the traces say about every answer of the model: what it was asked, and what it said. */
  const traced = async () => {
    const answers: Record<string, any>[] = [];
    for (const { id } of await operationsOf(db)) {
      const { steps } = await vi.waitFor(
        async () => {
          const found = await store.trace(id);
          // The trace of a run that waits is written again when it goes on.
          expect(found?.completionReason).toMatch(/^(done|waiting_for_human)$/);
          return found as { steps: Record<string, any>[] };
        },
        { interval: 100, timeout: 20_000 },
      );
      // A step only holds what no earlier step did.
      const pool: Record<string, any> = {};
      for (const { contextEngine: engine, messagesDelta, ...step } of steps) {
        Object.assign(pool, engine?.pool);
        if (step.stepType !== 'call_llm' || !step.outputTokens) continue;
        const said = messagesDelta.findLast(({ role }: { role: string }) => role === 'assistant');
        const found = (ref: string): any[] => {
          const { base, refs } = pool[ref];
          return [...(base ? found(base) : []), ...refs.map((one: string) => pool[one])];
        };
        answers.push({
          asked: engine && found(engine.outputRef),
          calls: said.tool_calls,
          content: step.content,
          model: [said.provider, said.model],
          tokens: [step.inputTokens, step.outputTokens],
        });
      }
    }
    const order = ({ content, calls }: Record<string, any>) => JSON.stringify([content, calls]);
    answers.sort((a, b) => order(a).localeCompare(order(b)));
    return JSON.parse(named(JSON.stringify(answers))) as typeof answers;
  };

  /** With `counts` off, the steps of a turn that goes on where the previous engine began another. */
  const compare = async (scenario: () => Scenario, { counts = true } = {}) => {
    const calls: AskedCall[][] = [];
    const traces: Awaited<ReturnType<typeof traced>>[] = [];
    const flow = await players.compare(() => {
      if (calls.length > 0) calls[0] = [...device.asked];
      calls.push(device.asked);
      device.reset();
      const played = onDevice(scenario());
      return {
        ...played,
        act: async (stage) => {
          await played.act?.(stage);
          if (played.end) return;
          await stage.until('done');
          traces.push(await traced());
        },
      };
    });
    const [previous, go] = calls.map((asked) =>
      given(asked).map((call) => (counts ? call : { ...call, stepIndex: 0 })),
    );
    // A turn that nobody takes on asks nothing.
    if (flow.requests.length > 0) expect(previous.some(({ payload }) => payload)).toBe(true);
    expect(go).toEqual(previous);
    // After a wait, the previous engine did not record what the model was asked.
    for (const [index, { asked }] of (traces[0] ?? []).entries())
      if (!asked) delete traces[1][index].asked;
    expect(traces[1]).toEqual(traces[0]);
    return flow;
  };

  const activate = {
    calls: [
      {
        args: { identifiers: ['lobe-agent'] },
        id: 'call_0',
        name: 'lobe-activator____activateTools',
      },
    ],
  };
  const dispatch = {
    calls: [
      {
        args: { description: 'Look', instruction: 'Look it up.' },
        id: 'call_1',
        name: 'lobe-agent____callSubAgent',
      },
    ],
  };
  const longTalk = async (tx: LobeChatDatabase) => {
    const at = (seconds: number) => new Date(now.getTime() - 600_000 + seconds * 1000);
    for (let index = 0; index < 12; index++)
      await tx.insert(messages).values({
        agentId,
        content: `Part ${index}. ${'Some words that fill the window. '.repeat(1500)}`,
        createdAt: at(index),
        id: `msg_old_${index}`,
        parentId: index ? `msg_old_${index - 1}` : null,
        role: index % 2 ? 'assistant' : 'user',
        topicId,
        updatedAt: at(index),
        userId,
      });
  };
  const resume = ({ operationId, service }: Stage, clientId = 'tab') =>
    service.resumeFromClientLlmWait({ llmExecutor: device.page.executor(clientId), operationId });
  const parked = async ({ until }: Stage) => {
    await until('waiting_for_client');
    // The previous engine writes the status once more at the end of its step.
    await new Promise((done) => setTimeout(done, 500));
  };
  const answerOf = async () => (await rowsOf(db)).findLast(({ role }) => role === 'assistant')!;
  const deviceAsked = (times: number) =>
    vi.waitFor(() => expect(device.asked.length).toBeGreaterThanOrEqual(times), {
      interval: 20,
      timeout: 30_000,
    });

  describe('is asked the same by both engines', { timeout: 180_000 }, () => {
    it('for an answer, a tool and the next turn', async () => {
      await compare(() => ({
        act: async ({ send, until }) => {
          await until('done');
          await send({
            clientIds: players.newIds(),
            llmExecutor: device.page.executor(),
            prompt: 'And now?',
            userInterventionConfig: headless,
          });
        },
        replies: [
          { calls: [look('call_1')], text: 'Let me look.' },
          { text: 'I can write.' },
          { text: 'Nothing.' },
        ],
      }));
    });

    it('after a decision that came from elsewhere', async () => {
      await compare(
        () => ({
          act: async ({ send, until, waitingCalls }) => {
            await until('waiting_for_human');
            const [{ messageId, toolCallId }] = await waitingCalls();
            await send({
              parentMessageId: messageId,
              resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
              userInterventionConfig: asking,
            });
          },
          replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }],
          send: { userInterventionConfig: asking },
        }),
        { counts: false },
      );
    });

    it('for a summary of a long conversation', async () => {
      const { requests } = await compare(() => ({
        prepare: longTalk,
        replies: [{ text: 'They talked about words.' }, { text: 'I can write.' }],
      }));
      expect(requests).toHaveLength(2);
    });

    it('for a sub-agent, on the channel of its parent', async () => {
      await compare(() => ({
        replies: [
          activate,
          dispatch,
          { calls: [look('call_2')] },
          { text: 'It says words.' },
          { text: 'I can write.' },
        ],
      }));
      expect(device.asked.map(({ channel, data }) => channel === data.operationId)).toEqual([
        true,
        true,
        false,
        false,
        true,
      ]);
    });

    it('after the model failed', async () => {
      await compare(() => ({
        replies: [{ status: 500, text: 'The model is loading.' }, { text: 'I can write.' }],
      }));
    });

    it('once, when the model refuses', async () => {
      await compare(() => ({
        end: 'error',
        replies: [{ status: 400, text: 'model "llama3" not found, try pulling it first' }],
      }));
    });

    it('after the answer broke off', async () => {
      await compare(() => ({
        replies: [{ cut: 1, text: 'I can' }, { text: 'I can write.' }],
      }));
    });

    it('for a message that joins the run', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async ({ vendorAsked }) => {
            await vendorAsked(1);
            await players.queue('Be brief.', 'steer', headless);
            resolve();
            await vendorAsked(2);
          },
          replies: [
            { calls: [look('call_1')], hold: promise, text: 'Let me see.' },
            { text: 'I can write.' },
          ],
        };
      });
    });
  });

  describe('waits the same on both engines', { timeout: 180_000 }, () => {
    it('until a page opens, which then runs the turn', async () => {
      const { stored } = await compare(() => ({
        act: async (stage) => {
          await parked(stage);
          await stage.note();
          device.page.open('later');
          expect(await resume(stage, 'later')).toMatchObject({ resumed: true });
          // Of several pages the first one gets it.
          expect(await resume(stage)).toEqual({ resumed: false });
        },
        replies: [{ calls: [look('call_1')], text: 'Let me look.' }, { text: 'I can write.' }],
        send: { llmExecutor: undefined },
      }));
      expect(stored[0]).toMatchObject({ runs: [{ status: 'waiting_for_client' }] });
      expect(device.asked.map(({ data }) => data.preferredClientId)).toEqual(['later', 'later']);
    });

    it('when the page is gone in the middle of a turn', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async (stage) => {
            await stage.vendorAsked(1);
            // The answer still arrives, and nobody is there for the next request.
            setTimeout(resolve, 200);
            await vi.waitFor(async () => expect((await answerOf()).tools).toBeTruthy(), {
              interval: 5,
              timeout: 20_000,
            });
            device.page.close();
            await parked(stage);
            await stage.note();
            device.page.open('again');
            expect(await resume(stage, 'again')).toMatchObject({ resumed: true });
          },
          replies: [
            { calls: [look('call_1')], hold: promise, text: 'Let me look.' },
            { text: 'I can write.' },
          ],
        };
      });
    });

    it('no longer than allowed', async () => {
      const { stored } = await compare(() => ({
        end: 'error',
        replies: [],
        send: { llmExecutor: undefined },
      }));
      expect(JSON.stringify(stored.at(-1))).toContain('wait_timeout');
    });

    it('until it is stopped', async () => {
      await compare(() => ({
        act: async (stage) => {
          await parked(stage);
          await stage.service.interruptTask({ operationId: stage.operationId, topicId });
          await stage.until('interrupted');
          expect(await resume(stage)).toEqual({ resumed: false });
        },
        end: 'interrupted',
        replies: [],
        send: { llmExecutor: undefined },
      }));
    });
  });

  describe('is told to stop like by the previous engine', { timeout: 180_000 }, () => {
    it('while it answers', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async ({ operationId, service, until, vendorAsked }) => {
            await vendorAsked(1);
            await new Promise((done) => setTimeout(done, 1000));
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            await vi.waitFor(() => expect(device.cancelled).toHaveLength(1), { timeout: 10_000 });
            expect(device.cancelled[0].callId).toBe(device.asked[0].data.callId);
            resolve();
          },
          end: 'interrupted',
          // The previous engine also kept an AbortError of its own on the run, which it does for
          // no other model and shows to nobody.
          read: async (tx) => {
            const { messages: rows, runs } = (await storedIn(tx)) as Talk;
            return { messages: rows, runs: runs.map((run) => ({ ...run, error: null })) };
          },
          replies: [{ hold: promise, text: 'I can write.' }],
        };
      });
    });
  });

  describe('survives', { timeout: 180_000 }, () => {
    const limits = [DEFAULT_LLM_RELAY_DEADLINES, UNLIMITED_LLM_RELAY_DEADLINES];
    const { idleMs } = DEFAULT_LLM_RELAY_DEADLINES;
    const lostAfter = (ms: number) => limits.forEach((one) => Object.assign(one, { idleMs: ms }));
    afterEach(() => lostAfter(idleMs));

    it('a page that is closed halfway, like the previous engine', async () => {
      lostAfter(3000);
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async ({ vendorAsked }) => {
            await vendorAsked(1);
            await new Promise((done) => setTimeout(done, 1000));
            device.page.close();
            device.page.open('other');
            resolve();
          },
          replies: [{ hold: promise, text: 'Half of it is lost.' }, { text: 'I can write.' }],
        };
      });
      expect(new Set(device.asked.map(({ data }) => data.callId)).size).toBe(2);
    });

    it('only with an error a gateway that is gone, like the previous engine', async () => {
      const { stored } = await compare(() => ({
        end: 'error',
        prepare: async () => {
          device.gateway.up = false;
        },
        replies: [],
      }));
      expect(JSON.stringify(stored)).toContain('relay_unsupported');
    });

    /** Another call takes over while the first one is still answered on the device. */
    const replaced = async (fail: () => Promise<void> | void) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await players.play(
        onDevice({
          act: async ({ vendorAsked }) => {
            await vendorAsked(1);
            await new Promise((done) => setTimeout(done, 1000));
            await fail();
            await deviceAsked(2);
            // What the first call still has to say comes while the second one is answered.
            resolve();
          },
          replies: [{ hold: promise, text: 'Too late, too late.' }, { text: 'I can write.' }],
        }),
        'go-v1',
      );
      const [first, second] = device.asked;
      expect(device.asked).toHaveLength(2);
      expect(second.payload).toBe(first.payload);
      expect(second.data.callId).not.toBe(first.data.callId);
      // It was no attempt of the model.
      expect(second.data.attempt).toBe(first.data.attempt);
      expect(device.cancelled.map(({ callId }) => callId)).toContain(first.data.callId);
      expect((await answerOf()).content).toBe('I can write.');
      expect(flow.stored).toMatchObject([
        { runs: [{ llmCalls: 1, status: 'done', stepCount: 1 }] },
      ]);
    };

    it('a worker that dies', () => replaced(() => players.worker.replaceEngine()));

    it('LobeHub Server going away', () => replaced(() => players.worker.loseHost()));
  });

  it(
    'is asked about its own model only, when the agent changes',
    { timeout: 180_000 },
    async () => {
      const use = (tx: LobeChatDatabase, agent: { model: string; provider: string }) =>
        tx.update(agents).set(agent).where(eq(agents.id, agentId));
      await compare(() => ({
        act: async ({ db: tx, send, until }) => {
          for (const [index, agent] of [local, { model: 'gpt-4o', provider: 'openai' }].entries()) {
            await until('done');
            await use(tx, agent);
            await send({
              clientIds: players.newIds(),
              llmExecutor: device.page.executor(),
              prompt: `Question ${index}`,
              userInterventionConfig: headless,
            });
            await vi.waitFor(() => expect(players.vendor.requests).toHaveLength(index + 2), {
              timeout: 30_000,
            });
          }
        },
        agent: { model: 'gpt-4o', provider: 'openai' },
        replies: [{ text: 'One.' }, { text: 'Two.' }, { text: 'Three.' }],
      }));
      expect(device.asked).toHaveLength(1);
    },
  );
});
