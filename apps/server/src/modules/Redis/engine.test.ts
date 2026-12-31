// @vitest-environment node
import { createServer, type Server, type Socket } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeEngineRedisClient, getEngineRedisClient } from './engine';

const env = vi.hoisted(() => ({
  AGENT_RUNTIME_REDIS_URL: undefined as string | undefined,
  REDIS_URL: 'redis://main.invalid:6379',
}));

vi.mock('@/envs/redis', () => ({ redisEnv: env }));

/** Accepts connections and answers nothing, or `+OK` to all it is asked. */
const listen = async (answers: boolean) => {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      // One reply for each command. A command begins with `*<number of parts>`.
      if (answers)
        socket.write('+OK\r\n'.repeat(data.toString().match(/^\*\d+\r$/gm)?.length ?? 0));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push({ server, sockets });
  const { port } = server.address() as { port: number };
  return `redis://127.0.0.1:${port}`;
};
const servers: { server: Server; sockets: Set<Socket> }[] = [];
const stop = async () => {
  for (const { server, sockets } of servers.splice(0)) {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
};

beforeEach(() => {
  env.AGENT_RUNTIME_REDIS_URL = undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await closeEngineRedisClient();
  await stop();
  vi.restoreAllMocks();
});

describe('the connection to the Redis of the agent engine', () => {
  it('does not exist without its URL, whatever REDIS_URL says', async () => {
    expect(await getEngineRedisClient()).toBeNull();
  });

  it('is one for the process', async () => {
    env.AGENT_RUNTIME_REDIS_URL = await listen(true);
    const client = await getEngineRedisClient();
    expect(await client!.set('key', 'value')).toBe('OK');
    expect(await getEngineRedisClient()).toBe(client);
  });

  it('gives up on a command nobody answers', async () => {
    env.AGENT_RUNTIME_REDIS_URL = await listen(false);
    const client = await getEngineRedisClient();
    await expect(client!.get('key')).rejects.toThrow('Command timed out');
  });

  it('throws at once while the connection is lost', async () => {
    env.AGENT_RUNTIME_REDIS_URL = await listen(true);
    const client = await getEngineRedisClient();
    await client!.set('key', 'value');
    await stop();
    await vi.waitFor(() => expect(client!.status).toBe('reconnecting'));
    await expect(getEngineRedisClient()).rejects.toThrow('Agent engine Redis connection is');
  });
});
