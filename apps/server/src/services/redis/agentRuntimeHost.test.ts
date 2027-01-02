// @vitest-environment node
import { type AddressInfo, createServer, type Socket } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeEngineHostRedisClient,
  getEngineHostRedisClient,
} from '@/server/modules/Redis/engine';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { ENGINE_REDIS, engineStore, hostStores, memoryStore } from './agentRuntimeHost';

const { env } = vi.hoisted(() => ({ env: { url: undefined as string | undefined } }));
vi.mock('@/envs/redis', async (original) => {
  const { redisEnv, ...rest } = await original<{ redisEnv: object }>();
  return {
    ...rest,
    redisEnv: {
      ...redisEnv,
      get AGENT_RUNTIME_REDIS_URL() {
        return env.url;
      },
    },
  };
});

const turn = (hostStore?: unknown) => ({ metadata: { turn: { epoch: 1, hostStore } } });
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error) => (error instanceof ConnectError ? error.code : error),
  );

describe('the store of a turn', () => {
  it('is the one its row names, and REDIS_URL without a word', () => {
    const [main, engine] = [memoryStore(), memoryStore()];
    const stores = hostStores(main, engine);
    expect(stores.all).toEqual([main, engine]);
    for (const old of [{}, { metadata: null }, { metadata: {} }, turn()])
      expect(stores.storeOf(old)).toBe(main);
    expect(stores.storeOf(turn(ENGINE_REDIS))).toBe(engine);
  });

  it.each([
    ['this server does not know the Redis of', undefined, ENGINE_REDIS],
    ['a newer server marked otherwise', memoryStore(), 'elsewhere'],
  ])('is no other one for a turn that %s', async (_name, engine, mark) => {
    const main = memoryStore();
    const store = hostStores(main, engine).storeOf(turn(mark));
    expect(store).not.toBe(main);
    const calls = [
      store.get('tool:a'),
      store.set('tool:a', '1', 1000),
      store.setNew('tool:a', '1', 1000),
      store.delete('tool:a'),
      store.claim('turn:deleted', 1, 1000),
      store.enqueue('turn:deleted', ['a']),
      store.done('turn:deleted', 'a'),
      store.publish('hello'),
      store.subscribe(() => {}),
    ];
    expect(calls).toHaveLength(Object.keys(main).length);
    expect(await Promise.all(calls.map(codeOf))).toEqual(calls.map(() => Code.Unavailable));
    expect(await main.get('tool:a')).toBeNull();
  });
});

/** Speaks just enough of the protocol of Redis, and can stop doing so with its connections open. */
async function openRedis() {
  const values = new Map<string, string>();
  const sockets = new Map<Socket, { deaf: boolean }>();
  let connections = 0;
  const answer = ([name, key, value]: string[]) => {
    if (name === 'info') return '$17\r\nredis_version:7.0\r\n';
    if (name === 'set') values.set(key, value);
    if (name !== 'get') return '+OK\r\n';
    const found = values.get(key);
    return found === undefined ? '$-1\r\n' : `$${found.length}\r\n${found}\r\n`;
  };
  const server = createServer((socket) => {
    connections += 1;
    const state = { deaf: false };
    sockets.set(socket, state);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('data', (data) => {
      if (state.deaf) return;
      // `*<parts>`, and then the length and the text of each part.
      const lines = data.toString().split('\r\n');
      for (let at = 0; at < lines.length - 1;) {
        const parts = Number(lines[at].slice(1));
        const words = Array.from({ length: parts }, (_, index) => lines[at + 2 + index * 2]);
        at += 1 + parts * 2;
        socket.write(answer([words[0].toLowerCase(), ...words.slice(1)]));
      }
    });
  });
  const listen = (port = 0) =>
    new Promise<void>((resolve) => {
      server.listen(port, '127.0.0.1', resolve);
    });
  await listen();
  const { port } = server.address() as AddressInfo;
  return {
    close: async () => {
      if (!server.listening) return;
      const closed = new Promise((resolve) => {
        server.close(resolve);
      });
      for (const socket of sockets.keys()) socket.destroy();
      await closed;
    },
    connections: () => connections,
    /** The connections of now stay open. New ones reach the Redis that took over. */
    goDeaf: () => {
      for (const state of sockets.values()) state.deaf = true;
    },
    reopen: () => listen(port),
    url: `redis://127.0.0.1:${port}`,
  };
}

describe('the store in the Redis of the engine', () => {
  let redis: Awaited<ReturnType<typeof openRedis>>;
  beforeEach(async () => {
    redis = await openRedis();
    env.url = redis.url;
    vi.spyOn(turnLog, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(async () => {
    await closeEngineHostRedisClient();
    await redis.close();
    vi.restoreAllMocks();
  });
  const open = () => engineStore(getEngineHostRedisClient()!, 'test');

  it('says that it is away, and goes on once it is back', async () => {
    const store = open();
    await store.set('tool:a', '1', 60_000);
    await redis.close();
    expect(await codeOf(store.get('tool:a'))).toBe(Code.Unavailable);
    expect(turnLog.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ command: 'get' }),
    );
    await redis.reopen();
    await vi.waitFor(async () => expect(await store.get('tool:a')).toBe('1'), 5000);
  }, 20_000);

  it('waits for a connection that is only being made again', async () => {
    const store = open();
    await store.set('tool:a', '1', 60_000);
    getEngineHostRedisClient()!.disconnect(true);
    expect(await store.get('tool:a')).toBe('1');
  });

  it('leaves a connection that takes commands and does not answer', async () => {
    const client = getEngineHostRedisClient()!;
    expect(client.options.commandTimeout).toBe(15_000);
    client.options.commandTimeout = 300;
    const store = open();
    await store.set('tool:a', '1', 60_000);
    const before = redis.connections();
    redis.goDeaf();
    expect(await codeOf(store.get('tool:a'))).toBe(Code.Unavailable);
    await vi.waitFor(async () => expect(await store.get('tool:a')).toBe('1'), 5000);
    expect(redis.connections()).toBe(before + 1);
  }, 20_000);
});
