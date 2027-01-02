// @vitest-environment node
import { type AddressInfo, createServer, type Socket } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeEngineHostRedisClient,
  getEngineHostRedisClient,
} from '@/server/modules/Redis/engine';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { createHostStore, hasEngineRedis } from './agentRuntimeHost';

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

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error) => (error instanceof ConnectError ? error.code : error),
  );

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
  const open = () => createHostStore('test');

  it('is used whenever there is one, and then no other', async () => {
    expect(hasEngineRedis()).toBe(true);
    await open().set('tool:a', '1', 60_000);
    expect(await open().get('tool:a')).toBe('1');
    env.url = undefined;
    expect(hasEngineRedis()).toBe(false);
    expect(await open().get('tool:a')).toBeNull();
  });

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
