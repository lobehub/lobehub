// @vitest-environment node
/**
 * Two servers that share what they know about running turns: in memory, and in a real Redis when
 * `AGENT_RUNTIME_HOST_REAL_REDIS_URL` points at a disposable one. It may run in cluster mode.
 */
import { connect, createServer, type Socket } from 'node:net';

import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { ToolRunResult } from '@lobechat/agent-runtime';
import { TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import { SignalResponseSchema, SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins, threads } from '@/database/schemas';
import { mcpService } from '@/server/services/mcp';
import * as resume from '@/server/services/mcp/elicitation/resume';
import { engineStore, type HostStore, memoryStore } from '@/server/services/redis/agentRuntimeHost';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { completeShell } from '../turn/deviceResult';
import {
  clean,
  collect,
  deployment,
  execute,
  executeResult,
  ids,
  noChildren,
  parse,
  request,
  scope,
  seed,
  services,
  step,
} from './host.testHelper';
import type { HostOperation } from './operation';
import { sealToolRun, type ToolRunFacts, toolRunFacts } from './runtime';
import { ToolHost } from './toolHost';
import { type EventServices, TurnEvents } from './turnEvents';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/server/services/agentSignal', () => ({
  emitAgentSignalSourceEvent: vi.fn(async () => undefined),
}));
vi.mock('@/server/services/realtime/runNotices', () => ({ announceRunChange: vi.fn() }));

const { AGENT_RUNTIME_HOST_REAL_REDIS_URL: redisUrl } = process.env;

const db = await getTestDB();
const turnId = ids.turn;

interface Places {
  close: () => Promise<void>;
  cut: () => void;
  mend: () => void;
  /** What a server opens for itself. */
  open: () => HostStore;
}

function inMemory(): Places {
  const store = memoryStore();
  let away = false;
  const reached = Object.fromEntries(
    Object.entries(store).map(([name, run]) => [
      name,
      async (...args: unknown[]) => {
        if (away) throw new ConnectError('away', Code.Unavailable);
        return (run as (...args: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as HostStore;
  return {
    close: async () => {},
    cut: () => void (away = true),
    mend: () => void (away = false),
    open: () => reached,
  };
}

/** The way to a Redis, which can be interrupted. */
async function openWay(url: string) {
  const { hostname, port } = new URL(url);
  const sockets = new Set<Socket>();
  let open = true;
  const server = createServer((socket) => {
    if (!open) return void socket.destroy();
    const target = connect(Number(port), hostname);
    for (const [own, other] of [
      [socket, target],
      [target, socket],
    ]) {
      sockets.add(own);
      own.on('error', () => {});
      own.on('close', () => {
        sockets.delete(own);
        other.destroy();
      });
      own.pipe(other);
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const cut = () => {
    open = false;
    for (const socket of sockets) socket.destroy();
  };
  const own = new URL(url);
  own.hostname = '127.0.0.1';
  own.port = String((server.address() as { port: number }).port);
  return { cut, end: () => server.close(), mend: () => void (open = true), url: own.href };
}

async function inRedis(): Promise<Places> {
  const way = await openWay(redisUrl!);
  const clients: Redis[] = [];
  const name = `${deployment.AGENT_RUNTIME_DEPLOYMENT_ID}-${Date.now()}-${Math.random()}`;
  const client = (url: string, options = {}) => {
    const redis = new Redis(url, { maxRetriesPerRequest: 3, ...options });
    redis.on('error', () => {});
    clients.push(redis);
    return redis;
  };
  return {
    close: async () => {
      const redis = client(redisUrl!);
      const keys = await redis.keys(`agent:*:${name}:*`);
      for (const key of keys) await redis.del(key);
      for (const redis of clients) redis.disconnect();
      way.cut();
      way.end();
    },
    cut: way.cut,
    mend: way.mend,
    open: () => engineStore(client(way.url, { commandTimeout: 15_000 }), name),
  };
}

const operationOf = async (id: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0] as HostOperation;

const requestOf = async (
  values: Parameters<typeof request>[1] = {},
  facts: ToolRunFacts = toolRunFacts({}),
) =>
  request(undefined, {
    deadlineMs: BigInt(Date.now() + 60_000),
    runtimeJson: JSON.stringify({ run: await sealToolRun(deployment, turnId, facts), step }),
    turnId,
    ...values,
  });
const codeOf = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error) => ConnectError.from(error).code,
  );
const oneOf = <T>(items: T[]) => items[Math.floor(Math.random() * items.length)];

describe.each([
  ['memory', async () => inMemory()],
  ['Redis', redisUrl ? inRedis : undefined],
] as const)('two servers, with keys in %s', (_name, openPlaces) => {
  let places: Places;
  const accepted = async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
  const openServer = (children = noChildren) => {
    const store = places.open();
    const refreshMaterials = vi.fn();
    const signal = vi.fn<EventServices['signal']>(accepted);
    const values = services(db, { children, refreshMaterials, signal, store });
    const host = new ToolHost(values);
    const events = new TurnEvents({
      attachTrace: async () => ({}),
      cancelTools: (...args) => host.cancel(...args),
      db,
      deployment,
      followUps: { deliverBackgroundResults: async () => {}, startNext: async () => {} },
      refreshMaterials,
      signal,
      store,
    });
    return { events, host, refreshMaterials, signal, store };
  };
  const mockTool = (run: (args: string, context: any) => Promise<ToolRunResult>) =>
    vi
      .spyOn(ToolExecutionService.prototype, 'executeTool')
      .mockImplementation(
        async (payload, context) => (await run(payload.arguments, context)) as never,
      );
  beforeEach(async () => {
    if (!openPlaces) return;
    places = await openPlaces();
    await seed(db);
  });
  afterEach(async () => {
    await drainAfterTasks();
    vi.restoreAllMocks();
    await places?.close();
  });
  afterAll(() => clean(db));

  it.skipIf(!openPlaces)(
    'run every call once, whichever of them its requests reach',
    async () => {
      const servers = [openServer(), openServer()];
      const ran: string[] = [];
      mockTool(async (args) => {
        ran.push(args);
        await new Promise((resolve) => {
          setTimeout(resolve, 100 + Math.random() * 200);
        });
        return { content: `did ${args}`, success: true };
      });
      const calls = Array.from({ length: 12 }, (_, index) => ({
        argumentsJson: JSON.stringify({ items: [index] }),
        dispatchId: `call-${index}`,
      }));
      const answers = await Promise.all(
        calls.flatMap((values) =>
          Array.from({ length: 4 }, async () => {
            const message = await requestOf(values);
            const { content } = await executeResult(oneOf(servers).host, message);
            expect(content).toBe(`did ${values.argumentsJson}`);
            // The answer was lost on its way, and the engine asks again.
            return executeResult(oneOf(servers).host, message);
          }),
        ),
      );
      expect(answers).toHaveLength(calls.length * 4);
      expect(ran.sort()).toEqual(calls.map(({ argumentsJson }) => argumentsJson).sort());
    },
    30_000,
  );

  it.skipIf(!openPlaces)('is cancelled through the other server', async () => {
    const [one, two] = [openServer(), openServer()];
    const started = Promise.withResolvers<void>();
    mockTool((_args, { abortSignal }) => {
      started.resolve();
      return new Promise((resolve) => {
        abortSignal.addEventListener('abort', () =>
          resolve({ content: 'stopped', success: false }),
        );
      });
    });
    const running = executeResult(one.host, await requestOf());
    await started.promise;
    await two.host.cancel(await operationOf(turnId), ['dispatch']);
    // Long before the next look at the key: by the message.
    expect((await running).content).toBe('stopped');
  });

  it.skipIf(!openPlaces)('gets an answer for its open MCP call through the other', async () => {
    const requests = {
      message: 'Who?',
      requestedSchema: { properties: { name: { type: 'string' } }, type: 'object' },
    };
    vi.spyOn(resume, 'resolveMcpInvocationManifest').mockResolvedValue({
      api: [{ name: 'noop' }],
      identifier: 'remote',
      mcpParams: { type: 'http', url: 'https://mcp.example.com' },
      meta: {},
      type: 'mcp',
    } as never);
    const callTool = vi.spyOn(mcpService, 'callTool').mockImplementation(async (params: any) => {
      const { host, signal } = params.elicitation;
      const { content } = await host.request(requests, { signal });
      return { content: `got ${content?.name}`, state: {}, success: true };
    });
    const manifest = {
      api: [{ description: '', name: 'noop', parameters: {} }],
      identifier: 'remote',
      meta: {},
      type: 'mcp',
    };
    const facts = toolRunFacts({
      operationToolSet: {
        enabledToolIds: ['remote'],
        manifestMap: {
          remote: {
            ...manifest,
            mcpParams: { type: 'http', url: 'https://mcp.example.com' },
          },
        },
        sourceMap: { remote: 'mcp' },
        tools: [],
      } as never,
    });
    const message = (values: Parameters<typeof request>[1] = {}) =>
      requestOf(
        {
          apiName: 'noop',
          argumentsJson: '{}',
          identifier: 'remote',
          manifestJson: JSON.stringify(manifest),
          source: 'mcp',
          ...values,
        },
        facts,
      );
    const [one, two] = [openServer(), openServer()];
    const question = await execute(one.host, await message());
    if (question.case !== 'deferred') throw new Error(`Got ${JSON.stringify(question.value)}`);
    const reply = await message({
      answerJson: '{"input":{"action":"accept","content":{"name":"Ann"}}}',
      continuation: question.value.continuation,
    });
    const answers = [two, one].map(({ host }) => executeResult(host, reply));
    expect((await Promise.all(answers)).map(({ content }) => content)).toEqual([
      'got Ann',
      'got Ann',
    ]);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!openPlaces)(
    'has what its sub-agent changed looked up by whichever hears of it',
    async () => {
      const child = `${turnId}-child`;
      const children = {
        ...noChildren,
        startSubAgent: vi.fn(async () => ({
          operationId: child,
          success: true,
          threadId: 'host-thread',
        })),
      };
      mockTool(async (_args, { subAgent }) => {
        await subAgent.run({ agentId: ids.agent, description: 'd', instruction: 'go' });
        return { content: '', deferred: true, state: { threadId: 'host-thread' }, success: true };
      });
      const [one, two] = [openServer(children as never), openServer()];
      expect((await execute(one.host, await requestOf())).case).toBe('deferred');

      await db.update(agentOperations).set({ status: 'waiting_for_async_tool' });
      await db
        .update(messagePlugins)
        .set({ apiName: 'callSubAgent', identifier: 'lobe-agent' })
        .where(eq(messagePlugins.id, ids.tool));
      await db
        .insert(threads)
        .values({ id: 'host-thread', topicId: ids.topic, type: 'isolation', userId: ids.user });
      await db.insert(agentOperations).values({
        agentId: ids.agent,
        id: child,
        topicId: ids.topic,
        trigger: 'chat',
        userId: ids.user,
        parentOperationId: turnId,
        startedAt: new Date(2000),
        status: 'done',
        threadId: 'host-thread',
      });
      await new MessageModel(db, ids.user).create(
        {
          agentId: ids.agent,
          content: 'It is red.',
          metadata: { operationId: child } as never,
          role: 'assistant',
          threadId: 'host-thread',
          topicId: ids.topic,
        },
        'child-answer',
      );
      const ended = create(TurnEventSchema, {
        epoch: 1n,
        eventId: `event-${child}`,
        kind: {
          case: 'finished',
          value: {
            elapsedMs: 4000n,
            finalMessageId: 'child-answer',
            reason: 'done',
            status: 'done',
          },
        },
        occurredAtMs: 5000n,
        scope: {
          ...scope,
          parentDispatchId: 'dispatch',
          parentTurnId: turnId,
          threadId: 'host-thread',
        },
        turnId: child,
      });
      await two.events.handle(ended);
      expect(two.refreshMaterials).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          late: true,
          request: expect.objectContaining({ toolCallId: ids.toolCall }),
        }),
        deployment,
      );
      // The engine sends an event again until it is confirmed.
      await one.events.handle(ended);
      expect([...one.signal.mock.calls, ...two.signal.mock.calls]).toHaveLength(1);
      expect(parse((two.signal.mock.calls[0][0].kind.value as any).stateJson)).toMatchObject({
        status: 'completed',
      });
    },
  );

  it.skipIf(!openPlaces)('waits for the card of a command as long on both', async () => {
    const [one, two] = [openServer(), openServer()];
    const report = ({ signal, store }: typeof one) =>
      completeShell(
        { db, signal: signal as never, store },
        turnId,
        { content: 'built', executionTimeMs: 5, success: true, toolCallId: 'not-stored' },
        { attempts: 0, intervalMs: 0 },
      );
    expect(await report(one)).toMatchObject({ reason: 'placeholder_missing' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60_000);
    expect(await report(two)).toMatchObject({ wait: 'wait_expired' });
  });

  it.skipIf(!openPlaces)(
    'say that they cannot serve a turn whose Redis is away, and go on once it is back',
    async () => {
      const [one, two] = [openServer(), openServer()];
      const gate = Promise.withResolvers<ToolRunResult>();
      const started = Promise.withResolvers<void>();
      const tool = mockTool(async (args) => {
        if (args !== '{"slow":true}') return { content: 'done', success: true };
        started.resolve();
        return gate.promise;
      });
      const slow = await requestOf({
        argumentsJson: '{"slow":true}',
        dispatchId: 'slow',
      });
      const connection = new AbortController();
      const lost = collect(one.host.execute(slow, connection.signal));
      await started.promise;
      connection.abort();
      await lost;

      places.cut();
      const next = await requestOf({ dispatchId: 'next' });
      expect(await codeOf(executeResult(two.host, slow))).toBe(Code.Unavailable);
      expect(await codeOf(executeResult(two.host, next))).toBe(Code.Unavailable);
      expect(await codeOf(two.host.cancel(await operationOf(turnId), ['slow']))).toBe(
        Code.Unavailable,
      );
      expect(tool).toHaveBeenCalledTimes(1);
      expect(one.signal).not.toHaveBeenCalled();

      places.mend();
      const again = executeResult(two.host, slow);
      gate.resolve({ content: 'at last', success: true });
      expect((await again).content).toBe('at last');
      expect((await executeResult(two.host, next)).content).toBe('done');
      expect(tool).toHaveBeenCalledTimes(2);
    },
    60_000,
  );
});
